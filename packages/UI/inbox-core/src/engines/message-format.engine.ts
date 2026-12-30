/**
 * Pure L0 Safe Markdown -> Sanitized Channel HTML, HTML/Markdown -> Slack `mrkdwn`,
 * and plain-text normalization engine.
 *
 * Shared by both browser (`@memberjunction/inbox-core/dom`) and server outbound channel
 * providers (`@memberjunction/inbox-server`) so Markdown-only callers (MobileApp, AI Agents,
 * API) and WYSIWYG HTML callers (`@memberjunction/html-editor-core`) render crisply across
 * Teams, Outlook, Gmail, and Slack. Zero runtime dependencies.
 */

const UNORDERED_LIST_ITEM_RE = /^[ \t]*[-*][ \t]+(.*)$/;
const ORDERED_LIST_ITEM_RE = /^[ \t]*\d+[.)][ \t]+(.*)$/;
const BLOCKQUOTE_LINE_RE = /^[ \t]*>[ \t]?(.*)$/;
const FENCE_OPEN_LINE_RE = /^[ \t]*```([a-zA-Z0-9_+-]*)[ \t]*$/;
const FENCE_CLOSE_LINE_RE = /^[ \t]*```[ \t]*$/;
const INLINE_FENCED_CODE_RE = /```([^`\n][^`]*?)```/g;
const SAFE_HREF_RE = /^(?:https?:\/\/[^\s"'<>]+|mailto:[^\s"'<>]+)$/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const BARE_URL_RE = /(^|[\s([{])(https?:\/\/[^\s<>'"]+)/gi;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const RICH_FORMATTING_SIGNAL_RE =
  /[\r\n]|^[ \t]*(?:[-*]|\d+[.)]|>|```)|\*\*[^*\n]+\*\*|~~[^~\n]+~~|```[^`]+```|`[^`\n]+`|\[[^\]\[]+\]\([^()\n]+\)|https?:\/\/[^\s<>'"]+|(^|[^\w*])\*[^\s*](?:[^*\n]*?[^\s*])?\*(?!\w)|(^|[^\w])_[^\s_](?:[^_\n]*?[^\s_])?_(?=$|[^\w])/m;

/** Escape all HTML-significant characters so untrusted text can never inject markup. */
export function EscapeInboxHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Validate that a URL uses an explicitly safe `http:`, `https:`, or `mailto:` scheme. */
export function IsSafeInboxHref(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) {
    return false;
  }
  if (!SAFE_HREF_RE.test(trimmed)) {
    return false;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const afterScheme = trimmed.replace(/^https?:\/\//i, '');
    return afterScheme.length > 0 && !afterScheme.startsWith('/');
  }
  return true;
}

/**
 * Normalize outbound plain text into clean, human-readable text with intact `\n` line breaks
 * for `BodyPlainText` and email `text/plain` fallbacks.
 */
export function NormalizePlainTextBody(markdown: string): string {
  if (!markdown) {
    return '';
  }
  return markdown
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/^(?:[ \t]*\n)+/, '')
    .replace(/(?:\n[ \t]*)+$/, '');
}

/**
 * Return `true` when `markdown` contains line breaks, lists, blockquotes, links, or inline
 * formatting that benefit from rich HTML (`multipart/alternative`) delivery.
 */
export function HasInboxRichFormattingOrLineBreaks(markdown: string): boolean {
  if (!markdown || !markdown.trim()) {
    return false;
  }
  return RICH_FORMATTING_SIGNAL_RE.test(markdown);
}

const MAX_EMPTY_WRAPPER_COLLAPSE_PASSES = 3; // bounds nested <div><p><span></span></p></div> cleanup to O(n)
const EMPTY_WRAPPER_TAG_RE = /<(div|p|span)(?:\s[^<>]*)?>(?:&nbsp;|<br\s*\/?>|\s)*<\/\1>/gi;
const SINGLE_BR_TAG_RE = /^<br\s*\/?>$/i;
const SINGLE_IMG_TAG_RE = /<img\b[^<>]*>/gi;
const TEAMS_HOSTED_IMG_SRC_RE =
  /\bsrc\s*=\s*(?:"https:\/\/graph\.microsoft\.com\/(?:v1\.0|beta)\/chats\/[^/"\s]+\/messages\/[^/"\s]+\/hostedContents\/[^/"\s?]+\/\$value"|'https:\/\/graph\.microsoft\.com\/(?:v1\.0|beta)\/chats\/[^/'\s]+\/messages\/[^/'\s]+\/hostedContents\/[^/'\s?]+\/\$value')/i;
const SAFE_INLINE_IMG_SRC_RE =
  /\bsrc\s*=\s*(?:"(?:data:|blob:)|'(?:data:|blob:)|(?:data:|blob:))/i;
const INLINE_EVENT_ATTR_RE = /(?:[\s/]+|(?<=["']))on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const META_REFRESH_ATTR_RE = /\bhttp-equiv\s*=\s*["']?refresh["']?/i;
const META_ANY_HTTP_EQUIV_RE = /\bhttp-equiv\b/i;
const TAG_NAME_START_RE = /^([a-z][a-z0-9-]*)/i;

function parseHtmlTagName(rawTag: string): { TagName: string; IsClosing: boolean; IsSelfClosing: boolean } {
  const trimmed = rawTag.trim();
  const isClosing = trimmed.startsWith('/');
  const isSelfClosing = !isClosing && trimmed.endsWith('/');
  const body = isClosing ? trimmed.slice(1).trim() : trimmed;
  const match = TAG_NAME_START_RE.exec(body);
  return {
    TagName: match ? match[1]!.toLowerCase() : '',
    IsClosing: isClosing,
    IsSelfClosing: isSelfClosing,
  };
}

function stripInlineEventAttrsInTag(rawTag: string): string {
  let cleaned = rawTag;
  let prev: string;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(INLINE_EVENT_ATTR_RE, '');
  } while (cleaned !== prev);
  return cleaned;
}

/**
 * Single-pass linear character scanner that strips disallowed HTML block elements, void/orphan
 * disallowed tags, optional `<meta http-equiv="refresh">` tags, and inline `on*=` attributes
 * without HTML-filtering regexes.
 */
export function StripDisallowedHtmlLinear(
  html: string,
  options: {
    BlockTags: ReadonlySet<string>;
    VoidOrSingleTags: ReadonlySet<string>;
    StripMetaRefresh?: boolean;
    StripAllMetaHttpEquiv?: boolean;
  },
): string {
  if (!html) return '';

  const scanPass = (source: string, stripOrphanAndAttrs: boolean): string => {
    const out: string[] = [];
    let skipUntilTag: string | null = null;
    let i = 0;

    while (i < source.length) {
      if (source[i] === '<') {
        const closeIdx = source.indexOf('>', i + 1);
        if (closeIdx === -1) {
          if (!skipUntilTag && !stripOrphanAndAttrs) {
            out.push(source.slice(i));
          }
          break;
        }
        const nextOpen = source.indexOf('<', i + 1);
        if (nextOpen !== -1 && nextOpen < closeIdx) {
          if (!skipUntilTag) {
            out.push(source.slice(i, nextOpen));
          }
          i = nextOpen;
          continue;
        }

        const rawTag = source.slice(i + 1, closeIdx);
        const parsed = parseHtmlTagName(rawTag);

        if (skipUntilTag) {
          if (parsed.IsClosing && parsed.TagName === skipUntilTag) {
            skipUntilTag = null;
          }
          i = closeIdx + 1;
          continue;
        }

        if (!parsed.IsClosing && options.BlockTags.has(parsed.TagName)) {
          if (!parsed.IsSelfClosing) {
            skipUntilTag = parsed.TagName;
          }
          i = closeIdx + 1;
          continue;
        }

        if (stripOrphanAndAttrs) {
          if (options.BlockTags.has(parsed.TagName) || options.VoidOrSingleTags.has(parsed.TagName)) {
            i = closeIdx + 1;
            continue;
          }
          if (
            parsed.TagName === 'meta' &&
            ((options.StripAllMetaHttpEquiv && META_ANY_HTTP_EQUIV_RE.test(rawTag)) ||
              (options.StripMetaRefresh && META_REFRESH_ATTR_RE.test(rawTag)))
          ) {
            i = closeIdx + 1;
            continue;
          }
          out.push(`<${stripInlineEventAttrsInTag(rawTag)}>`);
          i = closeIdx + 1;
          continue;
        }

        out.push(source.slice(i, closeIdx + 1));
        i = closeIdx + 1;
        continue;
      }

      const nextTag = source.indexOf('<', i);
      const end = nextTag === -1 ? source.length : nextTag;
      if (!skipUntilTag) {
        out.push(source.slice(i, end));
      }
      i = end;
    }

    return out.join('');
  };

  let cleaned = html;
  let outerPrev: string;
  do {
    outerPrev = cleaned;
    let blockPrev: string;
    do {
      blockPrev = cleaned;
      cleaned = scanPass(cleaned, false);
    } while (cleaned !== blockPrev);
    cleaned = scanPass(cleaned, true);
  } while (cleaned !== outerPrev);

  return cleaned;
}

function extractVisibleTextLinear(html: string): string {
  const out: string[] = [];
  let skipUntilTag: 'script' | 'style' | null = null;
  let i = 0;

  while (i < html.length) {
    if (html[i] === '<') {
      const closeIdx = html.indexOf('>', i + 1);
      if (closeIdx === -1) break;
      const parsed = parseHtmlTagName(html.slice(i + 1, closeIdx));
      if (skipUntilTag) {
        if (parsed.IsClosing && parsed.TagName === skipUntilTag) {
          skipUntilTag = null;
        }
      } else if (!parsed.IsClosing && (parsed.TagName === 'script' || parsed.TagName === 'style')) {
        if (!parsed.IsSelfClosing) {
          skipUntilTag = parsed.TagName;
        }
      }
      i = closeIdx + 1;
      continue;
    }
    const nextTag = html.indexOf('<', i);
    const end = nextTag === -1 ? html.length : nextTag;
    if (!skipUntilTag) {
      out.push(html.slice(i, end));
    }
    i = end;
  }

  return out.join('');
}

function trimLeadingBreaks(input: string): string {
  let current = input;
  for (;;) {
    const trimmed = current.trimStart();
    if (!trimmed.startsWith('<')) return trimmed;
    const gt = trimmed.indexOf('>');
    if (gt < 0 || !SINGLE_BR_TAG_RE.test(trimmed.slice(0, gt + 1))) {
      return trimmed;
    }
    current = trimmed.slice(gt + 1);
  }
}

function trimTrailingBreaks(input: string): string {
  let current = input;
  for (;;) {
    const trimmed = current.trimEnd();
    const lt = trimmed.lastIndexOf('<');
    if (lt < 0 || !SINGLE_BR_TAG_RE.test(trimmed.slice(lt))) {
      return trimmed;
    }
    current = trimmed.slice(0, lt);
  }
}

function collapseEmptyWrappersAndBreaks(html: string): string {
  let collapsed = html;
  for (let pass = 0; pass < MAX_EMPTY_WRAPPER_COLLAPSE_PASSES; pass++) {
    const next = collapsed.replace(EMPTY_WRAPPER_TAG_RE, '');
    if (next === collapsed) break;
    collapsed = next;
  }
  return trimTrailingBreaks(trimLeadingBreaks(collapsed));
}

/**
 * Remove Microsoft Teams inline `<attachment id="..."></attachment>` (and self-closing
 * `<attachment .../>`) placeholder tags in linear time directly against the original string
 * (Unicode-safe for characters whose lowercase expansion changes length, e.g. `İ`), without
 * regex backtracking, collapsing any empty block wrappers left solely by stripped placeholders.
 */
export function StripTeamsAttachmentPlaceholders(rawHtml: string): string {
  if (!rawHtml) {
    return '';
  }
  const openRe = /<attachment(?=[\s/>])/gi;
  const closeRe = /<\/attachment\s*>/gi;

  let out = '';
  let cursor = 0;
  let removedAny = false;
  let cachedClose: { Index: number; End: number } | null | undefined = undefined;
  let nextOpen: RegExpExecArray | null = openRe.exec(rawHtml);

  const findNextCloseAtOrAfter = (pos: number): { Index: number; End: number } | null => {
    if (cachedClose === null) return null;
    if (cachedClose !== undefined && cachedClose.Index >= pos) {
      return cachedClose;
    }
    closeRe.lastIndex = pos;
    const match = closeRe.exec(rawHtml);
    cachedClose = match ? { Index: match.index, End: match.index + match[0].length } : null;
    return cachedClose;
  };

  while (nextOpen !== null) {
    if (nextOpen.index < cursor) {
      openRe.lastIndex = cursor;
      nextOpen = openRe.exec(rawHtml);
      continue;
    }
    const openIdx = nextOpen.index;
    const openEnd = rawHtml.indexOf('>', openIdx);
    if (openEnd === -1) {
      out += rawHtml.slice(cursor);
      cursor = rawHtml.length;
      break;
    }

    out += rawHtml.slice(cursor, openIdx);
    removedAny = true;

    const isSelfClosing = rawHtml[openEnd - 1] === '/';
    openRe.lastIndex = openEnd + 1;
    const followingOpen = openRe.exec(rawHtml);

    if (isSelfClosing) {
      cursor = openEnd + 1;
      nextOpen = followingOpen;
      continue;
    }

    // Advance cachedClose monotonically (strictly O(n) even on repeated unclosed <attachment> tags).
    // If another <attachment opens before </attachment>, treat this tag as unclosed and strip only its opening tag.
    const closeMatch = findNextCloseAtOrAfter(openEnd + 1);
    if (!closeMatch || (followingOpen !== null && followingOpen.index < closeMatch.Index)) {
      cursor = openEnd + 1;
      nextOpen = followingOpen;
      continue;
    }
    cursor = closeMatch.End;
    if (followingOpen !== null && followingOpen.index >= cursor) {
      nextOpen = followingOpen;
    } else {
      openRe.lastIndex = cursor;
      nextOpen = openRe.exec(rawHtml);
    }
  }
  if (cursor < rawHtml.length) {
    out += rawHtml.slice(cursor);
  }

  if (!removedAny) {
    return rawHtml;
  }

  return collapseEmptyWrappersAndBreaks(out);
}

/**
 * Strip Microsoft Graph Teams `hostedContents` `<img>` tags once those images have been
 * extracted into structured `HostedImage` attachments, preventing broken image frames inside
 * the strict `img-src data: blob:` sandboxed reader iframe.
 */
export function StripTeamsHostedContentImages(rawHtml: string): string {
  if (!rawHtml || !rawHtml.toLowerCase().includes('/hostedcontents/')) {
    return rawHtml || '';
  }
  let removed = false;
  const stripped = rawHtml.replace(SINGLE_IMG_TAG_RE, (tag) => {
    if (TEAMS_HOSTED_IMG_SRC_RE.test(tag)) {
      removed = true;
      return '';
    }
    return tag;
  });
  return removed ? collapseEmptyWrappersAndBreaks(stripped) : rawHtml;
}

/**
 * Determine whether an HTML message body still contains visible user content after
 * stripping Microsoft Teams `<attachment>` placeholders and Graph `hostedContents` images.
 * Prevents rendering an empty blank iframe for attachment-only or hosted-image-only Teams messages.
 */
export function HasVisibleHtmlContent(rawHtml: string | null | undefined): boolean {
  if (!rawHtml || !rawHtml.trim()) {
    return false;
  }
  const withoutPlaceholders = StripTeamsHostedContentImages(StripTeamsAttachmentPlaceholders(rawHtml));
  if (!withoutPlaceholders.trim()) {
    return false;
  }
  if (/<(?:hr|svg|video|audio|canvas)\b/i.test(withoutPlaceholders)) {
    return true;
  }
  // Sandboxed reader iframes enforce `img-src data: blob:`, so only inline data:/blob: images render visually.
  const imgTags = withoutPlaceholders.match(SINGLE_IMG_TAG_RE);
  if (imgTags && imgTags.some((tag) => SAFE_INLINE_IMG_SRC_RE.test(tag))) {
    return true;
  }
  const textOnly = extractVisibleTextLinear(withoutPlaceholders);
  return textOnly.replace(/&nbsp;/gi, ' ').replace(/\u00a0/g, ' ').trim().length > 0;
}

const CHANNEL_DISALLOWED_BLOCK_TAGS = new Set<string>([
  'script',
  'noscript',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'base',
  'style',
]);
const CHANNEL_DISALLOWED_VOID_TAGS = new Set<string>(['meta', 'link']);

/**
 * Sanitize caller-supplied HTML before dispatching to channel APIs such as Microsoft Teams.
 * Strips active elements (`script`, `iframe`, `object`, `embed`, `form`, `style`, `meta`),
 * Teams `<attachment>` placeholders, inline event handlers (`on*`), and non-allowlisted URI
 * schemes (`javascript:`, `vbscript:`, `data:`).
 */
export function SanitizeInboxChannelHtml(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) {
    return '';
  }
  let cleaned = StripDisallowedHtmlLinear(
    StripTeamsAttachmentPlaceholders(rawHtml).replace(/\u0000/g, ''),
    {
      BlockTags: CHANNEL_DISALLOWED_BLOCK_TAGS,
      VoidOrSingleTags: CHANNEL_DISALLOWED_VOID_TAGS,
    },
  );

  cleaned = cleaned.replace(
    /\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_match, attr: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
      const value = (dq ?? sq ?? bare ?? '').trim();
      if (!IsSafeInboxHref(value)) {
        return `${attr}="#"`;
      }
      return `${attr}="${EscapeInboxHtml(value)}"`;
    },
  );
  return cleaned.trim();
}

/**
 * Convert user-authored Inbox Markdown into strictly XSS-safe channel HTML suitable for
 * Microsoft Teams (`contentType: 'html'`), Outlook, Gmail (`text/html`), and fallback rendering.
 *
 * All raw HTML is escaped before applying Markdown rules, and links are restricted to
 * `http:`, `https:`, and `mailto:` schemes.
 */
export function RenderInboxMarkdownToSafeHtml(markdown: string): string {
  const normalized = NormalizePlainTextBody(markdown);
  if (!normalized.trim()) {
    return '';
  }
  const lines = normalized.split('\n');
  return renderBlocks(lines);
}

function renderBlocks(lines: ReadonlyArray<string>): string {
  const htmlParts: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (!line.trim()) {
      index++;
      continue;
    }

    if (FENCE_OPEN_LINE_RE.test(line)) {
      const consumed = consumeFencedCodeBlock(lines, index);
      if (consumed) {
        htmlParts.push(consumed.Html);
        index = consumed.NextIndex;
        continue;
      }
    }

    if (UNORDERED_LIST_ITEM_RE.test(line)) {
      const consumed = consumeListBlock(lines, index, UNORDERED_LIST_ITEM_RE, 'ul');
      htmlParts.push(consumed.Html);
      index = consumed.NextIndex;
      continue;
    }

    if (ORDERED_LIST_ITEM_RE.test(line)) {
      const consumed = consumeListBlock(lines, index, ORDERED_LIST_ITEM_RE, 'ol');
      htmlParts.push(consumed.Html);
      index = consumed.NextIndex;
      continue;
    }

    if (BLOCKQUOTE_LINE_RE.test(line)) {
      const consumed = consumeBlockquoteBlock(lines, index);
      htmlParts.push(consumed.Html);
      index = consumed.NextIndex;
      continue;
    }

    const consumed = consumeParagraphBlock(lines, index);
    htmlParts.push(consumed.Html);
    index = consumed.NextIndex;
  }

  return htmlParts.join('');
}

function consumeListBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
  matcher: RegExp,
  tag: 'ul' | 'ol',
): { Html: string; NextIndex: number } {
  const items: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const match = matcher.exec(lines[index] ?? '');
    if (!match) {
      break;
    }
    const content = (match[1] ?? '').trim();
    items.push(`<li>${renderInline(content, true)}</li>`);
    index++;
  }

  return {
    Html: `<${tag}>${items.join('')}</${tag}>`,
    NextIndex: index,
  };
}

function consumeBlockquoteBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { Html: string; NextIndex: number } {
  const quotedLines: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const match = BLOCKQUOTE_LINE_RE.exec(lines[index] ?? '');
    if (!match) {
      break;
    }
    quotedLines.push(match[1] ?? '');
    index++;
  }

  const innerHtml = renderBlocks(quotedLines);
  return {
    Html: `<blockquote>${innerHtml}</blockquote>`,
    NextIndex: index,
  };
}

function consumeFencedCodeBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { Html: string; NextIndex: number } | null {
  let closeIndex = -1;
  for (let i = startIndex + 1; i < lines.length; i++) {
    if (FENCE_CLOSE_LINE_RE.test(lines[i] ?? '')) {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex === -1) {
    return null;
  }
  const codeLines = lines.slice(startIndex + 1, closeIndex);
  return {
    Html: `<pre><code>${EscapeInboxHtml(codeLines.join('\n'))}</code></pre>`,
    NextIndex: closeIndex + 1,
  };
}

function consumeParagraphBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { Html: string; NextIndex: number } {
  const paragraphLines: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (
      !line.trim() ||
      FENCE_OPEN_LINE_RE.test(line) ||
      UNORDERED_LIST_ITEM_RE.test(line) ||
      ORDERED_LIST_ITEM_RE.test(line) ||
      BLOCKQUOTE_LINE_RE.test(line)
    ) {
      break;
    }
    paragraphLines.push(renderInline(line, true));
    index++;
  }

  return {
    Html: `<p>${paragraphLines.join('<br>')}</p>`,
    NextIndex: index,
  };
}

function renderInline(rawLine: string, allowLinks: boolean): string {
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const idx = tokens.length;
    tokens.push(html);
    return `\u0000T${idx}\u0000`;
  };

  let working = rawLine.replace(INLINE_FENCED_CODE_RE, (_m, code: string) =>
    stash(`<pre><code>${EscapeInboxHtml(code.trim())}</code></pre>`),
  );
  working = working.replace(INLINE_CODE_RE, (_m, code: string) =>
    stash(`<code>${EscapeInboxHtml(code)}</code>`),
  );

  if (allowLinks) {
    working = extractMarkdownLinks(working, stash);
    working = extractBareUrls(working, stash);
  }

  const escaped = EscapeInboxHtml(working);
  const formatted = applyInlineEmphasis(escaped);
  return formatted.replace(/\u0000T(\d+)\u0000/g, (_m, idxStr: string) => tokens[Number(idxStr)] ?? '');
}

function replaceMarkdownLinks(
  input: string,
  replacer: (label: string, rawUrl: string) => string,
): string {
  let out = '';
  let i = 0;

  while (i < input.length) {
    const openBracket = input.indexOf('[', i);
    if (openBracket === -1) {
      out += input.slice(i);
      break;
    }
    const closeBracket = input.indexOf(']', openBracket + 1);
    if (closeBracket === -1 || input[closeBracket + 1] !== '(') {
      out += input.slice(i, openBracket + 1);
      i = openBracket + 1;
      continue;
    }

    const urlEnd = findBalancedLinkCloseParen(input, closeBracket + 2);
    if (urlEnd === -1) {
      out += input.slice(i, openBracket + 1);
      i = openBracket + 1;
      continue;
    }

    const label = input.slice(openBracket + 1, closeBracket);
    const rawUrl = input.slice(closeBracket + 2, urlEnd);
    if (!label || !rawUrl.trim()) {
      out += input.slice(i, openBracket + 1);
      i = openBracket + 1;
      continue;
    }

    out += input.slice(i, openBracket);
    out += replacer(label, rawUrl);
    i = urlEnd + 1;
  }

  return out;
}

function findBalancedLinkCloseParen(text: string, startIndex: number): number {
  let depth = 1;
  for (let i = startIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') {
      return -1;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function extractMarkdownLinks(input: string, stash: (html: string) => string): string {
  return replaceMarkdownLinks(input, (label, rawUrl) => {
    const trimmedUrl = rawUrl.trim();
    const renderedLabel = renderInline(label, false);
    if (!IsSafeInboxHref(trimmedUrl)) {
      return stash(renderedLabel);
    }
    const safeHref = EscapeInboxHtml(trimmedUrl);
    return stash(
      `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${renderedLabel}</a>`,
    );
  });
}

function extractBareUrls(input: string, stash: (html: string) => string): string {
  return input.replace(BARE_URL_RE, (_match, prefix: string, candidate: string) => {
    const { Url, Trailing } = splitTrailingUrlPunctuation(candidate);
    if (!IsSafeInboxHref(Url)) {
      return `${prefix}${candidate}`;
    }
    const escapedUrl = EscapeInboxHtml(Url);
    return `${prefix}${stash(`<a href="${escapedUrl}" target="_blank" rel="noopener noreferrer">${escapedUrl}</a>`)}${Trailing}`;
  });
}

function splitTrailingUrlPunctuation(candidate: string): { Url: string; Trailing: string } {
  let url = candidate;
  let trailing = '';

  const punctMatch = TRAILING_PUNCT_RE.exec(url);
  if (punctMatch) {
    trailing = punctMatch[0] + trailing;
    url = url.slice(0, url.length - punctMatch[0].length);
  }

  while (url.endsWith(')') || url.endsWith(']') || url.endsWith('}')) {
    const closeCh = url[url.length - 1]!;
    const openCh = closeCh === ')' ? '(' : closeCh === ']' ? '[' : '{';
    const openCount = countChar(url, openCh);
    const closeCount = countChar(url, closeCh);
    if (closeCount <= openCount) {
      break;
    }
    trailing = closeCh + trailing;
    url = url.slice(0, -1);
  }

  return { Url: url, Trailing: trailing };
}

function countChar(text: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ch) {
      count++;
    }
  }
  return count;
}

function applyInlineEmphasis(escaped: string): string {
  let out = escaped;
  out = out.replace(/\*\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/~~([^\s~](?:[^~]*?[^\s~])?)~~/g, '<s>$1</s>');
  out = out.replace(
    /(^|[^\w*])\*([^\s*](?:[^*]*?[^\s*])?)\*(?!\w)/g,
    '$1<em>$2</em>',
  );
  out = out.replace(
    /(^|[^\w])_([^\s_](?:[^_]*?[^\s_])?)_(?=$|[^\w])/g,
    '$1<em>$2</em>',
  );
  return out;
}

/**
 * Convert user-authored Inbox Markdown into Slack `mrkdwn`:
 * - `**bold**` -> `*bold*`
 * - `*italic*` -> `_italic_`
 * - `~~strike~~` -> `~strike~`
 * - `[label](url)` -> `<url|label>` (safe URLs only)
 * - `- item` / `* item` -> `• item` with preserved `\n` newlines
 */
export function RenderInboxMarkdownToSlackMrkdwn(markdown: string): string {
  const normalized = NormalizePlainTextBody(markdown);
  if (!normalized) {
    return '';
  }

  return normalized
    .split('\n')
    .map((line) => convertLineToSlackMrkdwn(line))
    .join('\n');
}

function convertLineToSlackMrkdwn(rawLine: string): string {
  let line = rawLine;
  let bulletPrefix = '';

  const bulletMatch = /^([ \t]*)[-*][ \t]+(.*)$/.exec(line);
  if (bulletMatch) {
    bulletPrefix = `${bulletMatch[1] ?? ''}• `;
    line = bulletMatch[2] ?? '';
  }

  const tokens: string[] = [];
  const stash = (value: string): string => {
    const idx = tokens.length;
    tokens.push(value);
    return `\u0000S${idx}\u0000`;
  };

  let working = line.replace(INLINE_CODE_RE, (full) => stash(full));
  working = replaceMarkdownLinks(working, (label, rawUrl) => {
    const trimmedUrl = rawUrl.trim();
    if (!IsSafeInboxHref(trimmedUrl)) {
      return stash(label);
    }
    return stash(`<${trimmedUrl}|${label}>`);
  });
  working = working.replace(/\*\*([^\s*](?:[^*]*?[^\s*])?)\*\*/g, (_m, boldText: string) =>
    stash(`*${boldText}*`),
  );
  working = working.replace(
    /(^|[^\w*])\*([^\s*](?:[^*]*?[^\s*])?)\*(?!\w)/g,
    '$1_$2_',
  );
  working = working.replace(/~~([^\s~](?:[^~]*?[^\s~])?)~~/g, '~$1~');

  const restored = working.replace(/\u0000S(\d+)\u0000/g, (_m, idxStr: string) => tokens[Number(idxStr)] ?? '');
  return `${bulletPrefix}${restored}`;
}

/**
 * Convert sanitized WYSIWYG HTML (e.g. produced by `@memberjunction/html-editor-core`) into
 * clean Slack `mrkdwn` with intact bullet lists, bold, italic, strike, code, and safe links.
 */
export function RenderInboxHtmlToSlackMrkdwn(rawHtml: string): string {
  const safe = SanitizeInboxChannelHtml(rawHtml);
  if (!safe) {
    return '';
  }

  // Stash Slack `<url|label>` tokens before stripping remaining HTML tags so
  // `stripHtmlTags` never mistakes Slack's angle-bracket link syntax for an HTML tag.
  const tokens: string[] = [];
  const stash = (value: string): string => {
    const idx = tokens.length;
    tokens.push(value);
    return `\u0000H${idx}\u0000`;
  };

  let out = safe;
  // Convert ordered lists to numbered lines first.
  out = out.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) => {
    let idx = 0;
    const converted = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_li, item: string) => {
      idx += 1;
      return `${idx}. ${item.trim()}\n`;
    });
    return `\n${converted}`;
  });
  // Convert unordered list items to Slack bullet lines without introducing double blank lines
  // immediately after a preceding closing block tag (e.g. `<div>Header:</div><ul>...`).
  out = out.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner: string) => {
    const converted = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_li, item: string) => `• ${item.trim()}\n`);
    return `\n${converted}`;
  });
  out = out.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, item: string) => `• ${item.trim()}\n`);

  // Inline formatting tags.
  out = out.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, dq: string | undefined, sq: string | undefined, text: string) => {
      const href = decodeBasicEntities((dq ?? sq ?? '').trim());
      const label = decodeBasicEntities(stripHtmlTags(text).trim());
      if (IsSafeInboxHref(href)) {
        return stash(label && label !== href ? `<${href}|${label}>` : `<${href}>`);
      }
      return label;
    },
  );
  out = out.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '*$1*');
  out = out.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '_$1_');
  out = out.replace(/<(?:s|del|strike)\b[^>]*>([\s\S]*?)<\/(?:s|del|strike)>/gi, '~$1~');
  out = out.replace(/<pre\b[^>]*>\s*<code\b[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_m, inner: string) =>
    stash(`\`\`\`\n${decodeBasicEntities(stripHtmlTags(inner))}\n\`\`\``),
  );
  out = out.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) =>
    stash(`\`\`\`\n${decodeBasicEntities(stripHtmlTags(inner))}\n\`\`\``),
  );
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  out = out.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const stripped = stripHtmlTags(inner.replace(/<br\s*\/?>/gi, '\n')).trim();
    return `\n${stripped.split('\n').map((l) => `> ${l}`).join('\n')}\n`;
  });

  // Block separators and line breaks: collapse `</div>\n` adjacent to a list newline cleanly.
  out = out.replace(/<br\s*\/?>/gi, '\n');
  out = out.replace(/<\/(?:div|p|h[1-6])>\s*\n/gi, '\n');
  out = out.replace(/<\/(?:div|p|h[1-6])>/gi, '\n');
  out = stripHtmlTags(out);
  out = decodeBasicEntities(out);
  out = out.replace(/\u0000H(\d+)\u0000/g, (_m, idxStr: string) => tokens[Number(idxStr)] ?? '');

  return NormalizePlainTextBody(out.replace(/\n{3,}/g, '\n\n'));
}

function stripHtmlTags(input: string): string {
  return input.replace(/<[^>]+>/g, '');
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

const PROTECTED_MARKDOWN_HTML_TAGS: ReadonlySet<string> = new Set([
  'code',
  'pre',
  'a',
  'style',
  'script',
  'blockquote',
]);

/**
 * Convert literal inline backtick code (`` `code` ``) and fenced code blocks (```` ```...``` ````)
 * remaining inside WYSIWYG HTML text nodes into semantic `<code>` / `<pre><code>` elements so
 * both Inbox bubbles and Microsoft Teams/Outlook recipients render crisp code pills rather than
 * raw backticks.
 *
 * Strictly linear O(n) HTML scanner: never alters tag attributes, URLs, or text already nested
 * inside `<code>`, `<pre>`, `<a>`, `<style>`, or `<script>`.
 */
export function NormalizeOutboundInboxHtml(rawHtml: string): string {
  if (!rawHtml || !rawHtml.includes('`')) {
    return rawHtml;
  }

  // Step 1: Collapse multi-block fenced code paragraphs produced by WYSIWYG editors:
  // e.g. `<p>```ts</p><p>const x = 1;</p><p>```</p>` -> `<pre><code>const x = 1;</code></pre>`
  const normalizedFences = collapseParagraphFencedCodeBlocks(rawHtml);

  // Step 2: Walk HTML linearly, transforming only unprotected text nodes outside <code>/<pre>/<a>.
  const out: string[] = [];
  const depthByTag = new Map<string, number>();
  let protectedDepth = 0;
  let i = 0;

  while (i < normalizedFences.length) {
    const ch = normalizedFences[i];
    if (ch === '<') {
      const gt = normalizedFences.indexOf('>', i + 1);
      if (gt === -1) {
        out.push(
          protectedDepth === 0
            ? convertTextNodeCodeMarkdown(normalizedFences.slice(i))
            : normalizedFences.slice(i),
        );
        break;
      }
      const rawTag = normalizedFences.slice(i + 1, gt);
      const parsed = parseHtmlTagName(rawTag);
      if (PROTECTED_MARKDOWN_HTML_TAGS.has(parsed.TagName) && !parsed.IsSelfClosing) {
        const current = depthByTag.get(parsed.TagName) ?? 0;
        if (parsed.IsClosing) {
          if (current > 0) {
            depthByTag.set(parsed.TagName, current - 1);
            protectedDepth = Math.max(0, protectedDepth - 1);
          }
        } else {
          depthByTag.set(parsed.TagName, current + 1);
          protectedDepth++;
        }
      }
      out.push(normalizedFences.slice(i, gt + 1));
      i = gt + 1;
      continue;
    }

    const nextLt = normalizedFences.indexOf('<', i);
    const end = nextLt === -1 ? normalizedFences.length : nextLt;
    const textSlice = normalizedFences.slice(i, end);
    out.push(protectedDepth === 0 ? convertTextNodeCodeMarkdown(textSlice) : textSlice);
    i = end;
  }

  return out.join('');
}

function collapseParagraphFencedCodeBlocks(html: string): string {
  if (!html.includes('```')) {
    return html;
  }

  // Strictly linear O(n) single-pass scanner collecting non-nested top-level <p>/<div> blocks
  // outside protected tags (<code>, <pre>, <a>, <style>, <script>, <blockquote>).
  // Never uses polynomial `[\s\S]*?` or `/<[^>]+>/` regexes so unclosed tags cannot cause ReDoS.
  const blocks: Array<{ Start: number; End: number; Inner: string; Plain: string }> = [];
  const protectedDepthByTag = new Map<string, number>();
  let protectedDepth = 0;
  let openBlock: { Tag: 'p' | 'div'; Start: number; InnerStart: number; Nested: boolean } | null = null;
  let pos = 0;

  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;
    const gt = html.indexOf('>', lt + 1);
    if (gt === -1) break;

    const rawTag = html.slice(lt + 1, gt);
    const parsed = parseHtmlTagName(rawTag);
    const tag = parsed.TagName;

    if (PROTECTED_MARKDOWN_HTML_TAGS.has(tag) && !parsed.IsSelfClosing) {
      const current = protectedDepthByTag.get(tag) ?? 0;
      if (parsed.IsClosing) {
        if (current > 0) {
          protectedDepthByTag.set(tag, current - 1);
          protectedDepth = Math.max(0, protectedDepth - 1);
        }
      } else {
        protectedDepthByTag.set(tag, current + 1);
        protectedDepth++;
        openBlock = null;
      }
      pos = gt + 1;
      continue;
    }

    if (protectedDepth === 0 && (tag === 'p' || tag === 'div') && !parsed.IsSelfClosing) {
      if (!parsed.IsClosing) {
        if (openBlock) {
          // Nested <p>/<div>: discard outer candidate and start tracking innermost leaf block.
          openBlock = { Tag: tag, Start: lt, InnerStart: gt + 1, Nested: true };
        } else {
          openBlock = { Tag: tag, Start: lt, InnerStart: gt + 1, Nested: false };
        }
      } else if (openBlock && openBlock.Tag === tag) {
        const inner = html.slice(openBlock.InnerStart, lt);
        const plain = extractLinearPlainTextFromHtmlFragment(inner).replace(/&nbsp;/gi, ' ').trim();
        blocks.push({
          Start: openBlock.Start,
          End: gt + 1,
          Inner: inner,
          Plain: plain,
        });
        openBlock = null;
      } else {
        openBlock = null;
      }
    }

    pos = gt + 1;
  }

  if (blocks.length === 0) {
    return html;
  }

  const out: string[] = [];
  let cursor = 0;
  let bIdx = 0;
  while (bIdx < blocks.length) {
    const blk = blocks[bIdx]!;
    if (blk.Start < cursor) {
      bIdx++;
      continue;
    }
    if (!FENCE_OPEN_LINE_RE.test(blk.Plain)) {
      bIdx++;
      continue;
    }
    let closeIdx = -1;
    let gapJumpIdx = -1;
    for (let j = bIdx + 1; j < blocks.length; j++) {
      // Only collapse contiguous sibling blocks (whitespace only between them); on the first
      // non-contiguous gap, jump bIdx directly past the gap so each block is visited once (O(n)).
      if (html.slice(blocks[j - 1]!.End, blocks[j]!.Start).trim().length > 0) {
        gapJumpIdx = j;
        break;
      }
      if (FENCE_CLOSE_LINE_RE.test(blocks[j]!.Plain)) {
        closeIdx = j;
        break;
      }
    }
    if (gapJumpIdx !== -1) {
      bIdx = gapJumpIdx;
      continue;
    }
    if (closeIdx === -1) {
      // No closing fence anywhere in the remaining contiguous run: stop linearly.
      break;
    }
    out.push(html.slice(cursor, blk.Start));
    const codeLines = blocks
      .slice(bIdx + 1, closeIdx)
      .map((item) => EscapeInboxHtml(decodeBasicEntities(extractLinearPlainTextFromHtmlFragment(item.Inner))));
    out.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
    cursor = blocks[closeIdx]!.End;
    bIdx = closeIdx + 1;
  }

  if (cursor === 0) {
    return html;
  }
  out.push(html.slice(cursor));
  return out.join('');
}

/**
 * Extract plain text from a small WYSIWYG HTML fragment in a single strictly linear `O(n)` pass,
 * turning `<br>` into `\n` and discarding all markup tokens without regex tag stripping.
 */
function extractLinearPlainTextFromHtmlFragment(fragment: string): string {
  if (!fragment.includes('<')) {
    return fragment;
  }
  const parts: string[] = [];
  let pos = 0;
  while (pos < fragment.length) {
    const lt = fragment.indexOf('<', pos);
    if (lt === -1) {
      parts.push(fragment.slice(pos));
      break;
    }
    if (lt > pos) {
      parts.push(fragment.slice(pos, lt));
    }
    const gt = fragment.indexOf('>', lt + 1);
    if (gt === -1) {
      break;
    }
    const parsed = parseHtmlTagName(fragment.slice(lt + 1, gt));
    if (parsed.TagName === 'br') {
      parts.push('\n');
    }
    pos = gt + 1;
  }
  return parts.join('');
}

function convertTextNodeCodeMarkdown(textNodeHtml: string): string {
  if (!textNodeHtml.includes('`')) {
    return textNodeHtml;
  }
  let out = '';
  let i = 0;
  const len = textNodeHtml.length;

  while (i < len) {
    const tick = textNodeHtml.indexOf('`', i);
    if (tick === -1) {
      out += textNodeHtml.slice(i);
      break;
    }
    if (tick > i) {
      out += textNodeHtml.slice(i, tick);
    }

    // Check fenced triple-backtick ```code``` first.
    if (textNodeHtml.startsWith('```', tick)) {
      const closeFence = textNodeHtml.indexOf('```', tick + 3);
      if (closeFence > tick + 3) {
        const inner = textNodeHtml.slice(tick + 3, closeFence).replace(/^\n+|\n+$/g, '');
        if (inner.length > 0) {
          out += `<pre><code>${inner}</code></pre>`;
          i = closeFence + 3;
          continue;
        }
      }
      out += '```';
      i = tick + 3;
      continue;
    }

    // Inline single-backtick `code` (no embedded newline, non-empty).
    const closeTick = textNodeHtml.indexOf('`', tick + 1);
    if (closeTick > tick + 1) {
      const inner = textNodeHtml.slice(tick + 1, closeTick);
      if (inner.length > 0 && !inner.includes('\n') && !inner.includes('\r')) {
        out += `<code>${inner}</code>`;
        i = closeTick + 1;
        continue;
      }
    }

    out += '`';
    i = tick + 1;
  }

  return out;
}
