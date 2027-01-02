/**
 * Pure L0 curated workplace emoji catalog, search/filter engine, and MRU recents helper.
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 * Used by both the L1 Emoji Picker controller and reaction shortcode/label normalization.
 */

/** Category identifier for the curated workplace emoji catalog. */
export type InboxEmojiCategoryId = 'smileys' | 'gestures' | 'celebration' | 'objects' | 'symbols';

/** Metadata for one emoji picker category tab. */
export interface InboxEmojiCategoryMeta {
  Key: InboxEmojiCategoryId;
  Label: string;
  IconClass: string;
}

/** Single entry in the curated workplace emoji catalog. */
export interface InboxEmojiEntry {
  Emoji: string;
  Name: string;
  Shortcode: string;
  Keywords: ReadonlyArray<string>;
  Category: InboxEmojiCategoryId;
}

/** Default maximum number of recently used emojis kept in the MRU strip. */
export const DEFAULT_MAX_RECENT_EMOJIS = 16; // displays up to 2 compact 8-column rows of recently used emojis

/** Ordered category tabs rendered in the Emoji Picker popover (Font Awesome Free icons only). */
export const INBOX_EMOJI_CATEGORIES: ReadonlyArray<InboxEmojiCategoryMeta> = Object.freeze([
  { Key: 'smileys', Label: 'Smileys & People', IconClass: 'fa-regular fa-face-smile' },
  { Key: 'gestures', Label: 'Gestures', IconClass: 'fa-regular fa-thumbs-up' },
  { Key: 'celebration', Label: 'Celebration & Hearts', IconClass: 'fa-solid fa-heart' },
  { Key: 'objects', Label: 'Objects & Work', IconClass: 'fa-solid fa-briefcase' },
  { Key: 'symbols', Label: 'Symbols & Checkmarks', IconClass: 'fa-solid fa-circle-check' },
]);

type CompactEmojiTuple = readonly [
  emoji: string,
  name: string,
  shortcode: string,
  keywords: string,
  category: InboxEmojiCategoryId,
];

const RAW_EMOJI_CATALOG: ReadonlyArray<CompactEmojiTuple> = [
  // ── Smileys & People (42) ──────────────────────────────────────────────────────────
  ['😀', 'Grinning face', 'grinning', 'smile happy grin cheer', 'smileys'],
  ['😃', 'Grinning face with big eyes', 'smiley', 'smile happy joy', 'smileys'],
  ['😄', 'Grinning face with smiling eyes', 'smile', 'happy laugh glad', 'smileys'],
  ['😁', 'Beaming face', 'grin', 'smile happy teeth excited', 'smileys'],
  ['😆', 'Grinning squinting face', 'laughing', 'haha lol laugh happy', 'smileys'],
  ['😅', 'Grinning face with sweat', 'sweat_smile', 'phew relief nervous laugh', 'smileys'],
  ['😂', 'Face with tears of joy', 'joy', 'laugh haha lol funny crying', 'smileys'],
  ['🤣', 'Rolling on the floor laughing', 'rofl', 'laugh lol hilarious haha', 'smileys'],
  ['😊', 'Smiling face with smiling eyes', 'blush', 'smile warm pleased happy', 'smileys'],
  ['😇', 'Smiling face with halo', 'innocent', 'angel good saint halo', 'smileys'],
  ['🙂', 'Slightly smiling face', 'slightly_smiling_face', 'smile okay polite', 'smileys'],
  ['🙃', 'Upside-down face', 'upside_down_face', 'silly sarcasm playful', 'smileys'],
  ['😉', 'Winking face', 'wink', 'flirt playful joke nudge', 'smileys'],
  ['😌', 'Relieved face', 'relieved', 'calm phew peaceful', 'smileys'],
  ['😍', 'Smiling face with heart-eyes', 'heart_eyes', 'love adore awesome crush', 'smileys'],
  ['🥰', 'Smiling face with hearts', 'smiling_face_with_3_hearts', 'love appreciate warm thanks', 'smileys'],
  ['😘', 'Face blowing a kiss', 'kissing_heart', 'kiss love thanks', 'smileys'],
  ['😋', 'Face savoring food', 'yum', 'yummy delicious tasty', 'smileys'],
  ['😜', 'Winking face with tongue', 'stuck_out_tongue_winking_eye', 'playful silly joke', 'smileys'],
  ['🧐', 'Face with monocle', 'face_with_monocle', 'inspect curious review examine', 'smileys'],
  ['🤓', 'Nerd face', 'nerd_face', 'geek smart code tech glasses', 'smileys'],
  ['😎', 'Smiling face with sunglasses', 'sunglasses', 'cool awesome smooth slick', 'smileys'],
  ['🤩', 'Star-struck', 'star-struck', 'wow amazed awesome excited star_struck', 'smileys'],
  ['🥳', 'Partying face', 'partying_face', 'party celebrate birthday hat congrats', 'smileys'],
  ['😏', 'Smirking face', 'smirk', 'smug cheeky knowing', 'smileys'],
  ['😒', 'Unamused face', 'unamused', 'meh unimpressed skeptical', 'smileys'],
  ['😞', 'Disappointed face', 'disappointed', 'sad down sorry', 'smileys'],
  ['😔', 'Pensive face', 'pensive', 'sad sorry thoughtful', 'smileys'],
  ['😕', 'Confused face', 'confused', 'unsure puzzled hmm', 'smileys'],
  ['🥺', 'Pleading face', 'pleading_face', 'please puppy eyes cute', 'smileys'],
  ['😢', 'Crying face', 'cry', 'sad tear sorry upset', 'smileys'],
  ['😭', 'Loudly crying face', 'sob', 'sad cry dramatic overwhelmed', 'smileys'],
  ['😤', 'Face with steam from nose', 'triumph', 'determined huff frustrated', 'smileys'],
  ['😡', 'Enraged face', 'rage', 'angry mad furious pouting', 'smileys'],
  ['🤯', 'Exploding head', 'exploding_head', 'mindblown shocked wow amazed', 'smileys'],
  ['😳', 'Flushed face', 'flushed', 'embarrassed surprised oops', 'smileys'],
  ['😱', 'Face screaming in fear', 'scream', 'shocked omg panic yikes', 'smileys'],
  ['🤔', 'Thinking face', 'thinking_face', 'hmm wonder ponder consider question', 'smileys'],
  ['🤭', 'Face with hand over mouth', 'face_with_hand_over_mouth', 'oops giggle secret whoops hand_over_mouth', 'smileys'],
  ['😬', 'Grimacing face', 'grimacing', 'awkward yikes cringe nervous', 'smileys'],
  ['🙄', 'Face with rolling eyes', 'face_with_rolling_eyes', 'eyeroll whatever ugh', 'smileys'],
  ['😮', 'Face with open mouth', 'open_mouth', 'surprised wow oh gasp', 'smileys'],
  ['😴', 'Sleeping face', 'sleeping', 'tired zzz nap sleepy', 'smileys'],
  ['🤖', 'Robot', 'robot_face', 'ai bot automation agent tech', 'smileys'],

  // ── Gestures (32) ──────────────────────────────────────────────────────────────────
  ['👍', 'Thumbs up', 'thumbsup', 'like yes ok approve agree good +1', 'gestures'],
  ['👎', 'Thumbs down', 'thumbsdown', 'dislike no disapprove disagree -1', 'gestures'],
  ['👏', 'Clapping hands', 'clap', 'applause bravo congrats kudos great', 'gestures'],
  ['🙌', 'Raising hands', 'raised_hands', 'hooray celebrate praise yay woohoo', 'gestures'],
  ['🫶', 'Heart hands', 'heart_hands', 'love appreciate support care', 'gestures'],
  ['🤝', 'Handshake', 'handshake', 'deal agree partnership welcome', 'gestures'],
  ['🙏', 'Folded hands', 'pray', 'thanks thank you please grateful appreciate', 'gestures'],
  ['💪', 'Flexed biceps', 'muscle', 'strong power got this crush it', 'gestures'],
  ['✌️', 'Victory hand', 'v', 'peace victory two win', 'gestures'],
  ['🤞', 'Crossed fingers', 'crossed_fingers', 'luck hope fingers crossed', 'gestures'],
  ['🤟', 'Love-you gesture', 'i_love_you_hand_sign', 'love rock appreciation', 'gestures'],
  ['🤘', 'Sign of the horns', 'the_horns', 'rock on awesome metal', 'gestures'],
  ['👌', 'OK hand', 'ok_hand', 'perfect nice ok got it crisp', 'gestures'],
  ['🤌', 'Pinched fingers', 'pinched_fingers', 'chef kiss perfection italian', 'gestures'],
  ['👈', 'Backhand index pointing left', 'point_left', 'left look here', 'gestures'],
  ['👉', 'Backhand index pointing right', 'point_right', 'right look here next', 'gestures'],
  ['👆', 'Backhand index pointing up', 'point_up_2', 'up above this agree', 'gestures'],
  ['👇', 'Backhand index pointing down', 'point_down', 'down below see', 'gestures'],
  ['☝️', 'Index pointing up', 'point_up', 'one note idea question', 'gestures'],
  ['✋', 'Raised hand', 'raised_hand', 'stop hi wait volunteer', 'gestures'],
  ['🤚', 'Raised back of hand', 'raised_back_of_hand', 'stop wait hand', 'gestures'],
  ['🖐️', 'Hand with fingers splayed', 'raised_hand_with_fingers_splayed', 'five hi stop', 'gestures'],
  ['🖖', 'Vulcan salute', 'spock-hand', 'spock live long prosper', 'gestures'],
  ['👋', 'Waving hand', 'wave', 'hello hi bye welcome hey', 'gestures'],
  ['🤙', 'Call me hand', 'call_me_hand', 'shaka call hang loose', 'gestures'],
  ['✍️', 'Writing hand', 'writing_hand', 'notes write sign edit', 'gestures'],
  ['🫡', 'Saluting face', 'saluting_face', 'yes sir respect on it ack', 'gestures'],
  ['👀', 'Eyes', 'eyes', 'looking watching reviewing on it seen', 'gestures'],
  ['🙋', 'Person raising hand', 'raising_hand', 'volunteer me question', 'gestures'],
  ['🤷', 'Person shrugging', 'shrug', 'dunno idk whatever unsure', 'gestures'],
  ['🤦', 'Person facepalming', 'face_palm', 'doh oops facepalm', 'gestures'],
  ['🫂', 'People hugging', 'people_hugging', 'hug support care thanks', 'gestures'],

  // ── Celebration & Hearts (34) ──────────────────────────────────────────────────────
  ['🎉', 'Party popper', 'tada', 'party celebrate congrats hooray hat confetti woohoo', 'celebration'],
  ['🎊', 'Confetti ball', 'confetti_ball', 'party celebrate congrats festive', 'celebration'],
  ['🎈', 'Balloon', 'balloon', 'party birthday celebrate fun', 'celebration'],
  ['🎁', 'Wrapped gift', 'gift', 'present surprise reward bonus', 'celebration'],
  ['🏆', 'Trophy', 'trophy', 'win winner award champion gold', 'celebration'],
  ['🥇', '1st place medal', 'first_place_medal', 'gold win first top best', 'celebration'],
  ['🥈', '2nd place medal', 'second_place_medal', 'silver second runner up', 'celebration'],
  ['🥉', '3rd place medal', 'third_place_medal', 'bronze third medal', 'celebration'],
  ['🏅', 'Sports medal', 'sports_medal', 'award achievement kudos', 'celebration'],
  ['👑', 'Crown', 'crown', 'king queen royal boss top', 'celebration'],
  ['🌟', 'Glowing star', 'star2', 'shine awesome brilliant kudos', 'celebration'],
  ['⭐', 'Star', 'star', 'favorite great top highlight', 'celebration'],
  ['✨', 'Sparkles', 'sparkles', 'magic polish clean shiny new', 'celebration'],
  ['💫', 'Dizzy', 'dizzy', 'star sparkle boom wow', 'celebration'],
  ['🔥', 'Fire', 'fire', 'lit hot awesome blazing ship', 'celebration'],
  ['💥', 'Collision', 'boom', 'boom impact blast pow', 'celebration'],
  ['🎆', 'Fireworks', 'fireworks', 'celebrate launch party boom', 'celebration'],
  ['🥂', 'Clinking glasses', 'clinking_glasses', 'cheers toast celebrate congrats', 'celebration'],
  ['🍾', 'Bottle with popping cork', 'champagne', 'celebrate launch toast party', 'celebration'],
  ['🎂', 'Birthday cake', 'birthday', 'cake birthday celebrate party', 'celebration'],
  ['🍰', 'Shortcake', 'cake', 'dessert treat sweet celebrate', 'celebration'],
  ['❤️', 'Red heart', 'heart', 'love like appreciate care favorite', 'celebration'],
  ['🧡', 'Orange heart', 'orange_heart', 'love warm care', 'celebration'],
  ['💛', 'Yellow heart', 'yellow_heart', 'love friendship happy gold', 'celebration'],
  ['💚', 'Green heart', 'green_heart', 'love green eco healthy', 'celebration'],
  ['💙', 'Blue heart', 'blue_heart', 'love trust calm blue', 'celebration'],
  ['💜', 'Purple heart', 'purple_heart', 'love purple awesome', 'celebration'],
  ['🖤', 'Black heart', 'black_heart', 'love dark minimal', 'celebration'],
  ['🤍', 'White heart', 'white_heart', 'love pure clean', 'celebration'],
  ['🩷', 'Pink heart', 'pink_heart', 'love sweet appreciation', 'celebration'],
  ['💖', 'Sparkling heart', 'sparkling_heart', 'love sparkle adore', 'celebration'],
  ['💝', 'Heart with ribbon', 'gift_heart', 'love gift thanks', 'celebration'],
  ['💔', 'Broken heart', 'broken_heart', 'sad heartbreak sorry', 'celebration'],
  ['❤️‍🔥', 'Heart on fire', 'heart_on_fire', 'passion love fire intense', 'celebration'],

  // ── Objects & Work (38) ────────────────────────────────────────────────────────────
  ['🚀', 'Rocket', 'rocket', 'launch ship fast deploy go moon', 'objects'],
  ['💡', 'Light bulb', 'bulb', 'idea insight bright smart tip', 'objects'],
  ['📌', 'Pushpin', 'pushpin', 'pin remember save note important', 'objects'],
  ['📍', 'Round pushpin', 'round_pushpin', 'location pin place mark', 'objects'],
  ['📎', 'Paperclip', 'paperclip', 'attach attachment file link', 'objects'],
  ['📝', 'Memo', 'memo', 'note notes document write task', 'objects'],
  ['✏️', 'Pencil', 'pencil2', 'edit write draft update', 'objects'],
  ['📅', 'Calendar', 'date', 'schedule date meeting event', 'objects'],
  ['🗓️', 'Spiral calendar', 'spiral_calendar_pad', 'schedule plan calendar', 'objects'],
  ['📊', 'Bar chart', 'bar_chart', 'data metrics analytics report', 'objects'],
  ['📈', 'Chart increasing', 'chart_with_upwards_trend', 'growth up metrics stonks', 'objects'],
  ['📉', 'Chart decreasing', 'chart_with_downwards_trend', 'down drop metrics', 'objects'],
  ['📋', 'Clipboard', 'clipboard', 'checklist list copy tasks', 'objects'],
  ['📁', 'File folder', 'file_folder', 'folder files organize', 'objects'],
  ['💻', 'Laptop', 'computer', 'work code dev tech screen', 'objects'],
  ['📱', 'Mobile phone', 'iphone', 'phone mobile call text', 'objects'],
  ['📧', 'E-mail', 'e-mail', 'email mail inbox message', 'objects'],
  ['📬', 'Open mailbox', 'mailbox_with_mail', 'inbox mail delivered', 'objects'],
  ['🔔', 'Bell', 'bell', 'alert notify reminder ping', 'objects'],
  ['🔕', 'Bell with slash', 'no_bell', 'mute silent quiet', 'objects'],
  ['⏰', 'Alarm clock', 'alarm_clock', 'time deadline urgent reminder', 'objects'],
  ['⏱️', 'Stopwatch', 'stopwatch', 'timer fast speed sprint', 'objects'],
  ['⏳', 'Hourglass not done', 'hourglass_flowing_sand', 'waiting pending time loading', 'objects'],
  ['🔒', 'Locked', 'lock', 'security private safe closed', 'objects'],
  ['🔓', 'Unlocked', 'unlock', 'open access unblocked', 'objects'],
  ['🔑', 'Key', 'key', 'access secret important unlock', 'objects'],
  ['🛠️', 'Hammer and wrench', 'hammer_and_wrench', 'build fix tools engineering', 'objects'],
  ['🔧', 'Wrench', 'wrench', 'fix repair config tool', 'objects'],
  ['⚙️', 'Gear', 'gear', 'settings config engine system', 'objects'],
  ['🧪', 'Test tube', 'test_tube', 'test experiment lab qa', 'objects'],
  ['🔬', 'Microscope', 'microscope', 'investigate inspect deep dive', 'objects'],
  ['🎯', 'Bullseye', 'dart', 'target goal exact spot on nailed it', 'objects'],
  ['🧩', 'Puzzle piece', 'jigsaw', 'fit solution integration piece', 'objects'],
  ['💼', 'Briefcase', 'briefcase', 'business work meeting office', 'objects'],
  ['☕', 'Hot beverage', 'coffee', 'coffee morning break tea cafe', 'objects'],
  ['🍕', 'Pizza', 'pizza', 'lunch food team treat', 'objects'],
  ['🐛', 'Bug', 'bug', 'issue defect software debug', 'objects'],
  ['⚡', 'High voltage', 'zap', 'fast power lightning quick energy', 'objects'],

  // ── Symbols & Checkmarks (34) ──────────────────────────────────────────────────────
  ['✅', 'Check mark button', 'white_check_mark', 'check done complete approved yes verified', 'symbols'],
  ['✔️', 'Check mark', 'heavy_check_mark', 'check yes done ok', 'symbols'],
  ['☑️', 'Check box with check', 'ballot_box_with_check', 'check done task complete', 'symbols'],
  ['❌', 'Cross mark', 'x', 'no cancel wrong reject close error', 'symbols'],
  ['❓', 'Red question mark', 'question', 'question ask what help', 'symbols'],
  ['❗', 'Red exclamation mark', 'exclamation', 'important alert urgent attention', 'symbols'],
  ['‼️', 'Double exclamation mark', 'bangbang', 'urgent critical alert', 'symbols'],
  ['⁉️', 'Exclamation question mark', 'interrobang', 'what really surprised', 'symbols'],
  ['💯', 'Hundred points', '100', 'perfect agree hundred score exact', 'symbols'],
  ['➕', 'Plus', 'heavy_plus_sign', 'add plus more', 'symbols'],
  ['➖', 'Minus', 'heavy_minus_sign', 'remove minus less', 'symbols'],
  ['🔄', 'Counterclockwise arrows', 'arrows_counterclockwise', 'refresh sync reload retry', 'symbols'],
  ['🔁', 'Repeat button', 'repeat', 'loop again repeat', 'symbols'],
  ['⬆️', 'Up arrow', 'arrow_up', 'up increase bump', 'symbols'],
  ['⬇️', 'Down arrow', 'arrow_down', 'down decrease', 'symbols'],
  ['➡️', 'Right arrow', 'arrow_right', 'next forward continue', 'symbols'],
  ['↗️', 'Up-right arrow', 'arrow_upper_right', 'open external trend', 'symbols'],
  ['🆕', 'NEW button', 'new', 'new fresh launch', 'symbols'],
  ['🆙', 'UP! button', 'up', 'bump up level', 'symbols'],
  ['🆗', 'OK button', 'ok', 'ok okay good fine', 'symbols'],
  ['🆘', 'SOS button', 'sos', 'help urgent emergency', 'symbols'],
  ['🏁', 'Chequered flag', 'checkered_flag', 'finish done race complete', 'symbols'],
  ['🚩', 'Triangular flag', 'triangular_flag_on_post', 'flag warning red flag blocker', 'symbols'],
  ['🟢', 'Green circle', 'large_green_circle', 'green go online healthy ok', 'symbols'],
  ['🟡', 'Yellow circle', 'large_yellow_circle', 'yellow caution pending warning', 'symbols'],
  ['🔴', 'Red circle', 'red_circle', 'red stop blocked live alert', 'symbols'],
  ['🔵', 'Blue circle', 'large_blue_circle', 'blue info status', 'symbols'],
  ['⚠️', 'Warning', 'warning', 'caution alert care risk', 'symbols'],
  ['🚫', 'Prohibited', 'no_entry_sign', 'blocked no stop forbidden', 'symbols'],
  ['♻️', 'Recycling symbol', 'recycle', 'reuse refactor clean green', 'symbols'],
  ['💬', 'Speech balloon', 'speech_balloon', 'comment chat discuss talk', 'symbols'],
  ['💭', 'Thought balloon', 'thought_balloon', 'thinking idea ponder', 'symbols'],
  ['📢', 'Loudspeaker', 'loudspeaker', 'announce broadcast fyi news', 'symbols'],
  ['📣', 'Megaphone', 'mega', 'announce shoutout news', 'symbols'],
];

function stripEmojiVariationSelectors(value: string): string {
  return value.replace(/\uFE0F/g, '').trim();
}

/** Complete frozen catalog of curated workplace emojis (~180 entries across 5 categories). */
export const INBOX_EMOJI_CATALOG: ReadonlyArray<InboxEmojiEntry> = Object.freeze(
  RAW_EMOJI_CATALOG.map(([Emoji, Name, Shortcode, keywordsStr, Category]) =>
    Object.freeze({
      Emoji,
      Name,
      Shortcode,
      Keywords: Object.freeze(
        keywordsStr
          .split(/\s+/)
          .map((k) => k.trim().toLowerCase())
          .filter(Boolean),
      ),
      Category,
    }),
  ),
);

const entryByExactEmoji = new Map<string, InboxEmojiEntry>();
const entryByStrippedEmoji = new Map<string, InboxEmojiEntry>();
const entryByShortcode = new Map<string, InboxEmojiEntry>();

for (const entry of INBOX_EMOJI_CATALOG) {
  entryByExactEmoji.set(entry.Emoji, entry);
  const stripped = stripEmojiVariationSelectors(entry.Emoji);
  if (!entryByStrippedEmoji.has(stripped)) {
    entryByStrippedEmoji.set(stripped, entry);
  }
  entryByShortcode.set(entry.Shortcode.toLowerCase(), entry);
}

/** Look up a catalog entry by Unicode emoji (tolerant of variation selector U+FE0F) or Slack shortcode. */
export function LookupEmojiEntry(emojiOrShortcode: string): InboxEmojiEntry | undefined {
  const trimmed = emojiOrShortcode.trim();
  if (!trimmed) return undefined;
  const unwrapped =
    trimmed.startsWith(':') && trimmed.endsWith(':') && trimmed.length > 2
      ? trimmed.slice(1, -1).trim()
      : trimmed;
  const direct = entryByExactEmoji.get(unwrapped);
  if (direct) return direct;
  const byStripped = entryByStrippedEmoji.get(stripEmojiVariationSelectors(unwrapped));
  if (byStripped) return byStripped;
  return entryByShortcode.get(unwrapped.toLowerCase());
}

/**
 * Return the emoji catalog scoped to an optional provider allowlist.
 * When `allowedEmojis` is `null` or `undefined`, returns the full curated catalog.
 * When `allowedEmojis` is an array, preserves the provider's allowlist order and synthesizes
 * clean fallback entries for any provider-allowed emoji not in the built-in catalog.
 */
export function GetEmojiCatalog(
  allowedEmojis?: ReadonlyArray<string> | null,
): ReadonlyArray<InboxEmojiEntry> {
  if (!Array.isArray(allowedEmojis)) {
    return INBOX_EMOJI_CATALOG;
  }
  const seen = new Set<string>();
  const filtered: InboxEmojiEntry[] = [];
  for (const raw of allowedEmojis) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const stripped = stripEmojiVariationSelectors(trimmed);
    if (seen.has(stripped)) continue;
    seen.add(stripped);
    const known = LookupEmojiEntry(trimmed);
    if (known) {
      filtered.push({ ...known, Emoji: trimmed });
    } else {
      filtered.push({
        Emoji: trimmed,
        Name: trimmed,
        Shortcode: trimmed,
        Keywords: [],
        Category: 'symbols',
      });
    }
  }
  return filtered;
}

/** Return catalog entries for a specific category, respecting an optional provider allowlist. */
export function GetEmojiCatalogByCategory(
  category: InboxEmojiCategoryId,
  allowedEmojis?: ReadonlyArray<string> | null,
): ReadonlyArray<InboxEmojiEntry> {
  return GetEmojiCatalog(allowedEmojis).filter((entry) => entry.Category === category);
}

/**
 * Instant case-insensitive search across emoji character, human name, shortcode, and keywords.
 * Ranks exact and prefix matches above substring matches so queries like `"party"`, `"thumbs"`,
 * `"fire"`, `"check"`, `"rocket"`, `"heart"`, `"eyes"`, and `"clap"` surface the best match first.
 */
export function SearchEmojiCatalog(
  query: string,
  allowedEmojis?: ReadonlyArray<string> | null,
): ReadonlyArray<InboxEmojiEntry> {
  const catalog = GetEmojiCatalog(allowedEmojis);
  const cleaned = query.trim().toLowerCase();
  if (!cleaned) {
    return catalog;
  }
  const strippedQuery = stripEmojiVariationSelectors(query.trim());
  const terms = cleaned.split(/\s+/).filter(Boolean);

  const scored: Array<{ Entry: InboxEmojiEntry; Score: number; Index: number }> = [];
  for (let i = 0; i < catalog.length; i++) {
    const entry = catalog[i]!;
    if (
      entry.Emoji === query.trim() ||
      (strippedQuery.length > 0 && stripEmojiVariationSelectors(entry.Emoji) === strippedQuery)
    ) {
      scored.push({ Entry: entry, Score: 0, Index: i });
      continue;
    }

    const nameLower = entry.Name.toLowerCase();
    const shortcodeLower = entry.Shortcode.toLowerCase();
    const haystack = `${nameLower} ${shortcodeLower} ${entry.Keywords.join(' ')}`;
    if (!terms.every((t) => haystack.includes(t))) {
      continue;
    }

    let score = 5;
    if (shortcodeLower === cleaned || nameLower === cleaned) {
      score = 1;
    } else if (entry.Keywords.includes(cleaned)) {
      score = 2;
    } else if (
      nameLower.startsWith(cleaned) ||
      shortcodeLower.startsWith(cleaned) ||
      entry.Keywords.some((k) => k.startsWith(cleaned))
    ) {
      score = 3;
    } else if (nameLower.includes(cleaned) || shortcodeLower.includes(cleaned)) {
      score = 4;
    }
    scored.push({ Entry: entry, Score: score, Index: i });
  }

  scored.sort((a, b) => (a.Score !== b.Score ? a.Score - b.Score : a.Index - b.Index));
  return scored.map((item) => item.Entry);
}

/**
 * Pure immutable MRU helper that moves `emoji` to the front of the recently-used strip,
 * deduplicating across variation selectors and capping at `maxCount` (default 16).
 */
export function RecordRecentEmoji(
  current: ReadonlyArray<string>,
  emoji: string,
  maxCount = DEFAULT_MAX_RECENT_EMOJIS,
): string[] {
  const trimmed = emoji.trim();
  if (!trimmed) return [...current];
  const canonical = LookupEmojiEntry(trimmed)?.Emoji ?? trimmed;
  const targetKey = stripEmojiVariationSelectors(canonical);
  const safeMax = Math.max(1, Math.floor(maxCount));
  const next: string[] = [canonical];
  for (const item of current) {
    if (next.length >= safeMax) break;
    const itemTrimmed = typeof item === 'string' ? item.trim() : '';
    if (!itemTrimmed) continue;
    const itemCanonical = LookupEmojiEntry(itemTrimmed)?.Emoji ?? itemTrimmed;
    if (stripEmojiVariationSelectors(itemCanonical) === targetKey) continue;
    next.push(itemCanonical);
  }
  return next;
}

/** Filter a user's recently-used emoji list against an optional restricted provider allowlist. */
export function FilterRecentEmojis(
  recents: ReadonlyArray<string> | null | undefined,
  allowedEmojis?: ReadonlyArray<string> | null,
): string[] {
  if (!Array.isArray(recents) || recents.length === 0) return [];
  const allowedKeys = Array.isArray(allowedEmojis)
    ? new Set(allowedEmojis.map((e) => stripEmojiVariationSelectors(e.trim())).filter(Boolean))
    : null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of recents) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = stripEmojiVariationSelectors(trimmed);
    if (!key || seen.has(key)) continue;
    if (allowedKeys && !allowedKeys.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}
