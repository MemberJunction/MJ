/**
 * Pure L0 Email Visible-Text Extraction & Embedded Quoted-History Splitting Engine.
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 * Uses strictly O(n) character-by-character scanning (zero regex `<script>`/`<style>` filtering,
 * zero polynomial regex backtracking).
 */

/** Result of splitting primary HTML email prose from embedded quoted reply/forward history. */
export interface SplitHtmlQuotedHistoryResult {
  MainHtml: string;
  QuotedHtml: string | null;
}

const HTML_QUOTE_START_PATTERNS: ReadonlyArray<RegExp> = [
  // Outlook Web / Desktop / Exchange reply/forward divider (with optional immediately preceding <hr> or <div id="appendonsend">)
  /(?:<div\b[^>]*\bid\s*=\s*["']appendonsend["'][^>]*>\s*<\/div>\s*)?(?:<hr\b[^>]*\/?>\s*)?<div\b[^>]*\bid\s*=\s*["']divRplyFwdMsg["'][^>]*>/i,
  // Gmail quote wrapper / container
  /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_quote(?:_container)?\b[^"']*["'][^>]*>/i,
  // Gmail blockquote
  /<blockquote\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_quote\b[^"']*["'][^>]*>/i,
  // Apple Mail / Thunderbird cited blockquote (with optional immediately preceding "On ... wrote:" line)
  /(?:<(?:div|p)\b[^>]*>\s*On\s+[\s\S]{1,180}?wrote:\s*<\/(?:div|p)>\s*)?<blockquote\b[^>]*\btype\s*=\s*["']cite["'][^>]*>/i,
];

const BLOCK_NEWLINE_CLOSE_TAGS: ReadonlySet<string> = new Set([
  'p',
  'div',
  'li',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);

function isAsciiTagNameChar(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57);
}

/** Decode standard quote, apostrophe, numeric, and ampersand HTML character references. */
export function DecodeBasicHtmlEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
    .replace(/&#0*34;|&#x0*22;/gi, '"')
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&');
}

/**
 * Strictly O(n) character-by-character HTML-to-plain-text extractor that skips `<script>` and `<style>`
 * subtrees (handling arbitrary whitespace/malformed closing tags like `</script >`) and strips tags
 * without regex-based HTML sanitization. Pure L0 (zero DOM dependency).
 */
export function ExtractVisibleTextFromHtml(html: string): string {
  if (!html) return '';
  const len = html.length;
  const lower = html.toLowerCase();
  const chunks: string[] = [];
  let skipRawTag: 'script' | 'style' | null = null;
  let i = 0;

  while (i < len) {
    if (skipRawTag !== null) {
      // Advance cleanly to the matching closing tag (`</script...>` or `</style...>`) with arbitrary whitespace before `>`.
      const closeToken = `</${skipRawTag}`;
      const closeIdx = lower.indexOf(closeToken, i);
      if (closeIdx === -1) {
        break;
      }
      const afterName = closeIdx + closeToken.length;
      const boundaryChar = afterName < len ? lower.charCodeAt(afterName) : 62;
      if (boundaryChar <= 32 || boundaryChar === 62 || boundaryChar === 47) {
        const gtIdx = lower.indexOf('>', afterName);
        if (gtIdx === -1) break;
        i = gtIdx + 1;
        skipRawTag = null;
      } else {
        i = afterName;
      }
      continue;
    }

    const ltIdx = html.indexOf('<', i);
    if (ltIdx === -1) {
      chunks.push(html.slice(i));
      break;
    }
    if (ltIdx > i) {
      chunks.push(html.slice(i, ltIdx));
    }

    // Parse tag opening / closing name linearly.
    let p = ltIdx + 1;
    let isClosing = false;
    if (p < len && html[p] === '/') {
      isClosing = true;
      p++;
    }
    while (p < len && html.charCodeAt(p) <= 32) p++;
    const nameStart = p;
    while (p < len && isAsciiTagNameChar(html.charCodeAt(p))) p++;
    const tagName = lower.slice(nameStart, p);

    // Walk to closing `>` while respecting quoted attribute values.
    let quote: '"' | "'" | null = null;
    while (p < len) {
      const ch = html[p]!;
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      p++;
    }
    if (p >= len) {
      break;
    }
    const isSelfClosing = p > ltIdx + 1 && html[p - 1] === '/';
    i = p + 1;

    if (!isClosing && !isSelfClosing && (tagName === 'script' || tagName === 'style')) {
      skipRawTag = tagName;
    } else if ((!isClosing && tagName === 'br') || (isClosing && BLOCK_NEWLINE_CLOSE_TAGS.has(tagName))) {
      chunks.push('\n');
    } else {
      chunks.push(' ');
    }
  }

  return DecodeBasicHtmlEntities(chunks.join('').replace(/&nbsp;/gi, ' '))
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Linear O(n) scanner extracting `<style>...</style>` blocks (handling whitespace in closing tags)
 * so quoted-history iframes inherit the original email's CSS classes without regex HTML filtering.
 */
function extractStyleBlocksLinear(html: string): string[] {
  const blocks: string[] = [];
  const lower = html.toLowerCase();
  let pos = 0;

  while (pos < lower.length) {
    const start = lower.indexOf('<style', pos);
    if (start === -1) break;
    const nextCode = start + 6 < lower.length ? lower.charCodeAt(start + 6) : 0;
    if (nextCode > 32 && nextCode !== 62 && nextCode !== 47) {
      pos = start + 6;
      continue;
    }
    const openEnd = lower.indexOf('>', start + 6);
    if (openEnd === -1) break;
    const closeStart = lower.indexOf('</style', openEnd + 1);
    if (closeStart === -1) break;
    const closeEnd = lower.indexOf('>', closeStart + 7);
    if (closeEnd === -1) break;
    blocks.push(html.slice(start, closeEnd + 1));
    pos = closeEnd + 1;
  }

  return blocks;
}

/**
 * Strictly O(n) linear scanner locating a generic `<hr>` immediately followed by an Outlook/Exchange
 * email header block (`From:` + `Sent:` or `@` + `Subject:`), avoiding itinerary false positives and
 * nested bounded regex quantifiers.
 */
function findHrEmailQuoteStartIndex(html: string): number {
  const lower = html.toLowerCase();
  let pos = 0;

  while (pos < lower.length) {
    const hrIdx = lower.indexOf('<hr', pos);
    if (hrIdx === -1) return -1;
    const nextCode = hrIdx + 3 < lower.length ? lower.charCodeAt(hrIdx + 3) : 0;
    if (nextCode > 32 && nextCode !== 62 && nextCode !== 47) {
      pos = hrIdx + 3;
      continue;
    }
    const hrEnd = lower.indexOf('>', hrIdx + 3);
    if (hrEnd === -1) return -1;
    const windowText = ExtractVisibleTextFromHtml(html.slice(hrEnd + 1, hrEnd + 1601)).toLowerCase();
    const trimmed = windowText.trimStart();
    if (trimmed.startsWith('from:')) {
      const hasSentOrEmailDate =
        trimmed.includes('sent:') || (trimmed.includes('@') && trimmed.includes('date:'));
      if (hasSentOrEmailDate && trimmed.includes('subject:')) {
        return hrIdx;
      }
    }
    pos = hrEnd + 1;
  }

  return -1;
}

/**
 * Detect embedded Outlook (`divRplyFwdMsg`), Gmail (`.gmail_quote`), Apple Mail (`blockquote[type=cite]`),
 * or `<hr>` + `From:/Sent:/To:/Subject:` quoted reply history inside HTML email bodies and split it
 * into `{ MainHtml, QuotedHtml }` so the UI can tuck quoted history behind a crisp `•••` toggle.
 * Preserves the full HTML unsplit when there is no substantive primary prose before the quote block,
 * or when `options.IsForwarded` is true (so forwarded content isn't hidden behind `•••`).
 * Copies `<style>` blocks into `QuotedHtml` so quoted frames retain email CSS classes.
 */
export function SplitHtmlQuotedHistory(
  html: string,
  options?: { IsForwarded?: boolean },
): SplitHtmlQuotedHistoryResult {
  if (!html || !html.trim() || options?.IsForwarded) {
    return { MainHtml: html, QuotedHtml: null };
  }

  let earliestIndex = -1;
  for (const pattern of HTML_QUOTE_START_PATTERNS) {
    const match = pattern.exec(html);
    if (match && match.index > 0) {
      if (earliestIndex === -1 || match.index < earliestIndex) {
        earliestIndex = match.index;
      }
    }
  }
  const hrIdx = findHrEmailQuoteStartIndex(html);
  if (hrIdx > 0 && (earliestIndex === -1 || hrIdx < earliestIndex)) {
    earliestIndex = hrIdx;
  }

  if (earliestIndex <= 0) {
    return { MainHtml: html, QuotedHtml: null };
  }

  const mainPart = html.slice(0, earliestIndex).trim();
  const quotedPart = html.slice(earliestIndex).trim();

  // Never collapse the entire email if there is no meaningful primary prose before the quote block.
  if (ExtractVisibleTextFromHtml(mainPart).length === 0 || ExtractVisibleTextFromHtml(quotedPart).length === 0) {
    return { MainHtml: html, QuotedHtml: null };
  }

  // Carry any `<style>` definitions from the main half into the quoted iframe so MSO/email classes remain styled.
  const styleBlocks = extractStyleBlocksLinear(mainPart);
  const styledQuoted =
    styleBlocks.length > 0 && !quotedPart.toLowerCase().includes('<style')
      ? `${styleBlocks.join('\n')}\n${quotedPart}`
      : quotedPart;

  return {
    MainHtml: mainPart,
    QuotedHtml: styledQuoted,
  };
}
