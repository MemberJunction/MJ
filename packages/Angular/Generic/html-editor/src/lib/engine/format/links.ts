/**
 * Recognising addresses in text — shared by the Space handler (autolink as you type) and
 * plain-text paste (autolink what arrived).
 *
 * Deliberately conservative: a scheme or a `www.` prefix is required, so `example.com` in
 * running prose stays text. A false positive is a link the user has to remove; a miss
 * costs them nothing.
 */

/** The three shapes recognised, as capture groups: scheme URL, `www.` host, email. */
export const LINK_SOURCE = String.raw`(?:(https?:\/\/[^\s<>"']+)|(www\.[^\s<>"']+)|([\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}))`;

/** Punctuation that trails an address in prose and is almost never part of it. */
const SIMPLE_TRAILING_PUNCTUATION = /[.,;:!?'"]/;

/** Closing-to-opening bracket pairs for balanced trailing-delimiter trimming (e.g. Wikipedia URLs). */
const MATCHING_OPEN_BRACKET: Readonly<Record<string, string>> = {
    ')': '(',
    ']': '[',
    '}': '{',
};

/** Schemes explicitly allowed in user-entered and programmatic link `href` values. */
const ALLOWED_HREF_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/** Control characters that browsers may ignore when parsing a URI scheme (e.g. `java\tscript:`). */
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

/** Matches a URI scheme prefix (`scheme:`). */
const URI_SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*:)/i;

/**
 * True when `href` uses an explicitly allowed scheme (`http:`, `https:`, `mailto:`, `tel:`)
 * or is a safe relative reference (`/`, `#`, `?`, or scheme-less relative path).
 *
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, and control-character obfuscations.
 */
export function IsSafeHref(href: string): boolean {
    const trimmed = href.trim();
    if (trimmed === '' || CONTROL_CHAR_PATTERN.test(trimmed)) {
        return false;
    }
    if (/^(\/|#|\?)/.test(trimmed)) {
        return true;
    }
    const scheme = URI_SCHEME_PATTERN.exec(trimmed);
    if (scheme) {
        return ALLOWED_HREF_SCHEMES.has(scheme[1].toLowerCase());
    }
    // No scheme prefix — relative path (e.g. `docs/page.html`).
    return true;
}

const ALLOWED_LINK_ATTRIBUTES: ReadonlySet<string> = new Set(['target', 'rel', 'title', 'class']);
const SAFE_DATA_OR_ARIA_ATTR = /^(?:data|aria)-[a-z0-9_-]+$/;

/**
 * Filter caller-supplied attributes for `<a>` elements using a strict allow-list
 * (`target`, `rel`, `title`, `class`, `data-*`, `aria-*`), storing trimmed lowercase names
 * so event handlers, overriding attributes (`href`, `srcdoc`, `formaction`), and invalid
 * attribute names cannot reach `setAttribute`.
 */
export function SanitizeLinkAttributes(
    attributes: Readonly<Record<string, string>>,
): Record<string, string> {
    const safe: Record<string, string> = {};
    for (const [name, value] of Object.entries(attributes)) {
        const lower = name.trim().toLowerCase();
        if (!ALLOWED_LINK_ATTRIBUTES.has(lower) && !SAFE_DATA_OR_ARIA_ATTR.test(lower)) {
            continue;
        }
        safe[lower] = value;
    }
    return safe;
}

/** A matched address, trimmed of trailing punctuation, with its resolved `href`. */
export interface LinkMatch {
    /** Character index of the address within the searched string. */
    Index: number;
    /** The address text, without trailing punctuation. */
    Text: string;
    Href: string;
}

/** Trim trailing prose punctuation while keeping balanced closing brackets (e.g. Wikipedia URLs). */
function trimTrailingPunctuation(raw: string): string {
    let text = raw;
    while (text.length > 0) {
        const last = text.charAt(text.length - 1);
        if (SIMPLE_TRAILING_PUNCTUATION.test(last)) {
            text = text.slice(0, -1);
            continue;
        }
        const open = MATCHING_OPEN_BRACKET[last];
        if (open) {
            let opens = 0;
            let closes = 0;
            for (let i = 0; i < text.length; i += 1) {
                if (text.charAt(i) === open) opens += 1;
                else if (text.charAt(i) === last) closes += 1;
            }
            if (closes > opens) {
                text = text.slice(0, -1);
                continue;
            }
        }
        break;
    }
    return text;
}

/** Interpret a regex match from {@link LINK_SOURCE}; null if trimming leaves nothing. */
export function InterpretLinkMatch(match: RegExpExecArray): LinkMatch | null {
    const text = trimTrailingPunctuation(match[0]);
    if (text.length === 0) {
        return null;
    }
    let href = text;
    if (match[3]) {
        href = `mailto:${text}`;
    } else if (match[2]) {
        href = `http://${text}`;
    }
    return { Index: match.index, Text: text, Href: href };
}

/** Every address in `text`, in order. */
export function FindLinks(text: string): LinkMatch[] {
    const pattern = new RegExp(LINK_SOURCE, 'gi');
    const links: LinkMatch[] = [];
    for (const match of text.matchAll(pattern)) {
        const link = InterpretLinkMatch(match as RegExpExecArray);
        if (link) {
            links.push(link);
        }
    }
    return links;
}

/** The address that ends exactly at the end of `text`, if any. */
export function FindTrailingLink(text: string): LinkMatch | null {
    const match = new RegExp(`${LINK_SOURCE}$`, 'i').exec(text);
    return match ? InterpretLinkMatch(match) : null;
}
