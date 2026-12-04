/**
 * Rules for an agent's icon in a messaging app: reads a Font Awesome class and checks accent colors.
 * Browser-safe: no Node imports.
 */

/** A Font Awesome Free style folder. */
export type FontAwesomeStyle = 'solid' | 'regular' | 'brands';

/** The style and the candidate icon names of an `IconClass`. */
export interface FontAwesomeClassParts {
    Style: FontAwesomeStyle;
    Names: string[];
}

/** The background of a Font Awesome icon when the publisher has no accent color: MJ blue. */
export const DEFAULT_ICON_ACCENT = '#0076B6';

const STYLE_WORDS: Readonly<Record<string, FontAwesomeStyle>> = {
    'fa-solid': 'solid', fas: 'solid',
    'fa-regular': 'regular', far: 'regular',
    'fa-brands': 'brands', fab: 'brands',
};

/** Pro styles. Free has no such files, so they use the solid icon. */
const PRO_STYLE_WORDS = new Set(['fa-light', 'fal', 'fa-thin', 'fat', 'fa-duotone', 'fad', 'fa-sharp', 'fass', 'fasr', 'fasl', 'fast', 'fa-sharp-duotone']);

/** Size, layout and animation words. They name no icon. */
const MODIFIER_WORD = /^fa-(fw|xs|sm|lg|xl|2xs|2xl|\d+x|spin|spin-pulse|spin-reverse|pulse|beat|beat-fade|bounce|fade|flip|shake|border|inverse|li|ul|stack|stack-1x|stack-2x|pull-left|pull-right|flip-horizontal|flip-vertical|flip-both|rotate-90|rotate-180|rotate-270|rotate-by|width-auto|classic)$/;

const ICON_NAME_WORD = /^fa-([a-z0-9]+(?:-[a-z0-9]+)*)$/;

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** Reads the style and the candidate names of a Font Awesome class. Null when it names no icon. */
export function ParseFontAwesomeClass(iconClass: string | null | undefined): FontAwesomeClassParts | null {
    const words = (iconClass ?? '').trim().split(/\s+/).filter((word) => word.length > 0);
    let style: FontAwesomeStyle = 'solid';
    const names: string[] = [];
    for (const word of words) {
        if (Object.hasOwn(STYLE_WORDS, word)) {
            style = STYLE_WORDS[word];
        } else if (!PRO_STYLE_WORDS.has(word) && !MODIFIER_WORD.test(word)) {
            const match = ICON_NAME_WORD.exec(word);
            if (match) {
                names.push(match[1]);
            }
        }
    }
    return names.length > 0 ? { Style: style, Names: names } : null;
}

/** True when the value is a `#RRGGBB` color. */
export function IsHexColor(value: string | null | undefined): boolean {
    return HEX_COLOR.test((value ?? '').trim());
}
