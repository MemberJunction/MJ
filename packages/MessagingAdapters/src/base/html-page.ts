/**
 * @module @memberjunction/messaging-adapters
 * @description Finds a whole HTML page in artifact text, and removes the escaped characters that a
 * model writes into HTML text.
 */

/** The start of a whole HTML page: a doctype or an `<html>` tag. */
const HTML_PAGE_START = /^\s*(<!doctype\s+html|<html[\s>])/i;

/** Escaped line breaks, tabs and quotes that a model writes into HTML text. */
const ESCAPED_HTML_CHARACTERS = /\\(\\?[nt]|")/g;

/** True when the text is a whole HTML page, for example one an agent saved as a Markdown document. */
export function IsHtmlPage(text: string): boolean {
    return HTML_PAGE_START.test(text);
}

/**
 * HTML with the escaped quotes made plain and the escaped line breaks and tabs removed, as MJ
 * Explorer shows an agent's HTML.
 */
export function RemoveEscapedHtmlCharacters(html: string): string {
    return html.replace(ESCAPED_HTML_CHARACTERS, (match) => (match === '\\"' ? '"' : ''));
}
