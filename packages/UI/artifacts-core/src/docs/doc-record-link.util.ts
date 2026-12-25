/**
 * Pure L0 parsing, rendering, and trigger helpers for durable document record-mention links
 * (`@{"_mode":"mention","type":"record",...}`).
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 * Host permission & metadata lookup adapters stay in `@memberjunction/ng-artifacts`.
 */

const ARTIFACTS_ENTITY_LOWER = 'mj: artifacts';

/** Safe fragment URL prefix emitted in Markdown Preview mode for readable doc-link chips (`[EnableHtml]="false"`). */
export const DOC_LINK_PREVIEW_HREF_READABLE = '#mj-doc-link-readable/';

/** Safe fragment URL prefix emitted in Markdown Preview mode for unreadable/checking doc-link chips (`[EnableHtml]="false"`). */
export const DOC_LINK_PREVIEW_HREF_UNREADABLE = '#mj-doc-link-unreadable/';

/** Resolved viewer access state for a durable record link chip. */
export type DocRecordLinkAccessState = 'readable' | 'unreadable' | 'checking';

/** Active `[[...` trigger detected before the caret in edit/suggest mode. */
export interface ActiveDocLinkTrigger {
  TriggerStart: number;
  Query: string;
}

/** Minimal token span contract compatible with `@memberjunction/ai-core-plus` `ParsedDocRecordLink`. */
export interface DocRecordLinkTokenSpan {
  startIndex: number;
  endIndex: number;
}

/** Pure L0 structural representation of a parsed durable record-mention link. */
export interface PureParsedDocRecordLink {
  Token: DocRecordLinkTokenSpan;
  EntityName: string;
  Label: string;
  Keys: Record<string, string | number>;
  KeySignature: string;
  RawToken: string;
}

/**
 * Field names on a record-mention token that are never primary-key values.
 * Matches `ConversationUtility.RECORD_LINK_RESERVED_KEYS` in `@memberjunction/ai-core-plus`.
 * Composite PK fields that collide with these live under nested `keys`.
 */
export const RECORD_LINK_RESERVED_KEYS: ReadonlySet<string> = new Set([
  '_mode',
  'type',
  'name',
  'entityName',
  'configurationId',
  'configurationName',
  'configId',
  'config',
  'keys',
  'id',
]);

interface RawRecordMentionPayload {
  _mode?: string;
  type?: string;
  entityName?: string;
  name?: string;
  id?: string | number;
  keys?: Record<string, string | number>;
  primaryKeyValues?: Record<string, string | number>;
  [key: string]: unknown;
}

function escapeHtmlPure(raw: string): string {
  return (raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Stable deduplication / cache key for a parsed record link's target entity and PK values. */
export function BuildDocRecordLinkKeySignature(
  entityName: string,
  keys: Record<string, string | number>,
): string {
  const normalizedEntity = entityName.trim().toLowerCase();
  const sortedKeys = Object.keys(keys)
    .sort()
    .map((k) => `${k}=${String(keys[k]).trim().toLowerCase()}`)
    .join('&');
  return `${normalizedEntity}|${sortedKeys}`;
}

/**
 * Finds character ranges of Markdown fenced code blocks (`` ``` `` / `~~~`) and CommonMark
 * inline backtick code spans in linear O(N) time without backtracking regexes.
 */
function findMarkdownCodeRanges(text: string): Array<{ Start: number; End: number }> {
  const ranges: Array<{ Start: number; End: number }> = [];
  const len = text.length;
  let i = 0;
  let atLineStart = true;

  while (i < len) {
    if (atLineStart) {
      let indent = i;
      while (indent < len && indent - i < 3 && text[indent] === ' ') {
        indent++;
      }
      const fenceChar = text[indent];
      if (fenceChar === '`' || fenceChar === '~') {
        let fenceLen = 0;
        while (indent + fenceLen < len && text[indent + fenceLen] === fenceChar) {
          fenceLen++;
        }
        if (fenceLen >= 3) {
          const fenceStart = i;
          const lineEnd = text.indexOf('\n', indent + fenceLen);
          if (lineEnd === -1) {
            ranges.push({ Start: fenceStart, End: len });
            break;
          }
          let scan = lineEnd + 1;
          let closed = false;
          while (scan < len) {
            let closeIndent = scan;
            while (closeIndent < len && closeIndent - scan < 3 && text[closeIndent] === ' ') {
              closeIndent++;
            }
            let closeLen = 0;
            while (closeIndent + closeLen < len && text[closeIndent + closeLen] === fenceChar) {
              closeLen++;
            }
            const nextNl = text.indexOf('\n', scan);
            const currLineEnd = nextNl === -1 ? len : nextNl;
            if (closeLen >= fenceLen) {
              const tail = text.slice(closeIndent + closeLen, currLineEnd).trim();
              if (tail.length === 0) {
                const blockEnd = nextNl === -1 ? len : nextNl + 1;
                ranges.push({ Start: fenceStart, End: blockEnd });
                i = blockEnd;
                atLineStart = true;
                closed = true;
                break;
              }
            }
            if (nextNl === -1) {
              break;
            }
            scan = nextNl + 1;
          }
          if (!closed) {
            ranges.push({ Start: fenceStart, End: len });
            break;
          }
          continue;
        }
      }
    }

    const ch = text[i];
    if (ch === '\\' && i + 1 < len) {
      atLineStart = false;
      i += 2;
      continue;
    }
    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < len && text[i + tickLen] === '`') {
        tickLen++;
      }
      const spanStart = i;
      let scan = i + tickLen;
      let foundEnd = -1;
      while (scan < len) {
        if (text[scan] === '`') {
          let closeLen = 0;
          while (scan + closeLen < len && text[scan + closeLen] === '`') {
            closeLen++;
          }
          if (closeLen === tickLen) {
            foundEnd = scan + closeLen;
            break;
          }
          scan += closeLen;
          continue;
        }
        scan++;
      }
      if (foundEnd !== -1) {
        ranges.push({ Start: spanStart, End: foundEnd });
        i = foundEnd;
        atLineStart = false;
        continue;
      }
      i += tickLen;
      atLineStart = false;
      continue;
    }

    atLineStart = ch === '\n';
    i++;
  }

  return ranges;
}

function isInsideRanges(index: number, ranges: ReadonlyArray<{ Start: number; End: number }>): boolean {
  for (const r of ranges) {
    if (index >= r.Start && index < r.End) {
      return true;
    }
    if (r.Start > index) {
      break;
    }
  }
  return false;
}

function findMatchingJsonObjectEnd(text: string, braceStart: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = braceStart; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/**
 * Extracts all primary-key values from a record-mention token payload, matching
 * `ConversationUtility.RecordLinkKeyMap` semantics:
 * 1. Nested `keys` (or legacy `primaryKeyValues`) for reserved-name PK collisions
 * 2. Every non-reserved string/number sibling property (the standard `CreateRecordLink` format)
 * 3. Lowercase `id` as a fallback alias for `ID`
 */
function extractRecordLinkKeyMap(payload: RawRecordMentionPayload): Record<string, string | number> {
  const keys: Record<string, string | number> = {};
  const nestedSource = payload.keys ?? payload.primaryKeyValues;
  if (nestedSource && typeof nestedSource === 'object') {
    for (const [k, v] of Object.entries(nestedSource)) {
      if ((typeof v === 'string' && v !== '') || typeof v === 'number') {
        keys[k] = v;
      }
    }
  }
  for (const [k, v] of Object.entries(payload)) {
    if (RECORD_LINK_RESERVED_KEYS.has(k)) {
      continue;
    }
    if (typeof v === 'string' || typeof v === 'number') {
      keys[k] = v;
    }
  }
  if (
    keys['ID'] == null &&
    ((typeof payload.id === 'string' && payload.id.length > 0) || typeof payload.id === 'number')
  ) {
    keys['ID'] = payload.id;
  }
  return keys;
}

/**
 * Pure L0 extractor for durable record-mention tokens (`@{"_mode":"mention","type":"record",...}`),
 * skipping Markdown fenced code blocks and inline code spans by default (`SkipCode: true`).
 */
export function ExtractDocRecordLinksPure(
  text: string,
  options?: { SkipCode?: boolean },
): PureParsedDocRecordLink[] {
  if (!text || !text.includes('@{')) {
    return [];
  }
  const skipCode = options?.SkipCode ?? true;
  const codeRanges = skipCode && (text.includes('`') || text.includes('~')) ? findMarkdownCodeRanges(text) : [];
  const results: PureParsedDocRecordLink[] = [];
  let searchPos = 0;

  while (searchPos < text.length) {
    const tokenStart = text.indexOf('@{', searchPos);
    if (tokenStart < 0) {
      break;
    }
    if (codeRanges.length > 0 && isInsideRanges(tokenStart, codeRanges)) {
      searchPos = tokenStart + 2;
      continue;
    }
    const tokenEnd = findMatchingJsonObjectEnd(text, tokenStart + 1);
    if (tokenEnd < 0) {
      searchPos = tokenStart + 2;
      continue;
    }
    const rawJson = text.slice(tokenStart + 1, tokenEnd);
    let payload: RawRecordMentionPayload | null = null;
    try {
      payload = JSON.parse(rawJson) as RawRecordMentionPayload;
    } catch {
      payload = null;
    }
    if (
      payload &&
      payload._mode === 'mention' &&
      payload.type === 'record' &&
      typeof payload.entityName === 'string' &&
      payload.entityName.trim().length > 0
    ) {
      const entityName = payload.entityName.trim();
      const keys = extractRecordLinkKeyMap(payload);
      const label = (typeof payload.name === 'string' ? payload.name.trim() : '') || entityName;
      results.push({
        Token: { startIndex: tokenStart, endIndex: tokenEnd },
        EntityName: entityName,
        Label: label,
        Keys: keys,
        KeySignature: BuildDocRecordLinkKeySignature(entityName, keys),
        RawToken: text.slice(tokenStart, tokenEnd),
      });
      searchPos = tokenEnd;
      continue;
    }
    searchPos = tokenStart + 2;
  }

  return results;
}

/**
 * Pure L0 helper replacing every durable record-mention token in `markdown` with its stored
 * display label as plain text (used for Markdown, PDF, and DOCX export).
 */
export function StripDocRecordLinksToPlainTextPure(markdown: string): string {
  if (!markdown || !markdown.includes('@{')) {
    return markdown ?? '';
  }
  const links = ExtractDocRecordLinksPure(markdown);
  if (links.length === 0) {
    return markdown;
  }
  let result = markdown;
  for (let i = links.length - 1; i >= 0; i--) {
    const link = links[i];
    result = result.slice(0, link.Token.startIndex) + link.Label + result.slice(link.Token.endIndex);
  }
  return result;
}

/**
 * Renders one durable record-mention token as an inline HTML chip using ONLY its stored label.
 *
 * - Readable: clickable (`role="link"`, `tabindex="0"`, `title="Open <label>"`).
 * - Unreadable / checking: greyed, non-clickable (`aria-disabled="true"`, `title="You don't have access"`).
 */
export function RenderDocRecordLinkChipHtml(
  link: Pick<PureParsedDocRecordLink, 'EntityName' | 'Label' | 'Keys' | 'RawToken'>,
  state: DocRecordLinkAccessState,
  options?: { Editable?: boolean },
): string {
  const isReadable = state === 'readable';
  const escapedLabel = escapeHtmlPure(link.Label);
  const escapedEntity = escapeHtmlPure(link.EntityName);
  const escapedKeys = escapeHtmlPure(JSON.stringify(link.Keys));
  const escapedRaw = escapeHtmlPure(link.RawToken);
  const isArtifact = link.EntityName.trim().toLowerCase() === ARTIFACTS_ENTITY_LOWER;
  const iconClass = isArtifact ? 'fa-solid fa-file-lines' : 'fa-solid fa-up-right-from-square';
  const editableAttr = options?.Editable ? ' contenteditable="false"' : '';

  const stateClass = isReadable ? 'mj-doc-link-chip--readable' : 'mj-doc-link-chip--unreadable';
  const interactionAttrs = isReadable
    ? ` role="link" tabindex="0" title="${escapeHtmlPure(`Open ${link.Label}`)}" aria-label="${escapeHtmlPure(`Open ${link.Label}`)}"`
    : ` aria-disabled="true" title="You don&#39;t have access" aria-label="${escapeHtmlPure(`${link.Label} — You don't have access`)}"`;

  return (
    `<span class="mj-doc-link-chip ${stateClass}" data-doc-record-link="true" data-doc-link-access="${state}"` +
    ` data-doc-link-raw="${escapedRaw}" data-record-entity="${escapedEntity}" data-record-keys="${escapedKeys}"` +
    `${editableAttr}${interactionAttrs}>` +
    `<i class="${iconClass}" aria-hidden="true"></i>` +
    `<span class="mj-doc-link-chip__label">${escapedLabel}</span>` +
    `</span>`
  );
}

/** Escapes Markdown inline formatting characters inside a link label so stored titles render literally. */
function escapeMarkdownLinkLabel(label: string): string {
  return label
    .replace(/\\/g, '\\\\')
    .replace(/([[\]*_`~<>])/g, '\\$1')
    .replace(/\r?\n/g, ' ');
}

/** Escapes double quotes and backslashes inside a Markdown link title attribute (`"..."`). */
function escapeMarkdownLinkTitle(title: string): string {
  return title
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ');
}

/**
 * Replaces every durable record-mention token outside Markdown code spans/fences with a safe
 * Markdown fragment link (`#mj-doc-link-readable/...` or `#mj-doc-link-unreadable/...`) using
 * ONLY the stored label.
 */
export function ReplaceDocRecordLinksWithPreviewMarkdown<
  TLink extends PureParsedDocRecordLink = PureParsedDocRecordLink,
>(
  markdown: string,
  getState: (link: TLink) => DocRecordLinkAccessState,
  extractLinks?: (text: string) => TLink[],
): string {
  if (!markdown || !markdown.includes('@{')) {
    return markdown ?? '';
  }
  const links = extractLinks
    ? extractLinks(markdown)
    : (ExtractDocRecordLinksPure(markdown, { SkipCode: true }) as TLink[]);
  if (links.length === 0) {
    return markdown;
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const link of links) {
    if (link.Token.startIndex > cursor) {
      parts.push(markdown.slice(cursor, link.Token.startIndex));
    }
    const isReadable = getState(link) === 'readable';
    const prefix = isReadable ? DOC_LINK_PREVIEW_HREF_READABLE : DOC_LINK_PREVIEW_HREF_UNREADABLE;
    const href = `${prefix}${encodeURIComponent(link.KeySignature)}`;
    const title = isReadable ? `Open ${link.Label}` : "You don't have access";
    parts.push(`[${escapeMarkdownLinkLabel(link.Label)}](${href} "${escapeMarkdownLinkTitle(title)}")`);
    cursor = link.Token.endIndex;
  }
  if (cursor < markdown.length) {
    parts.push(markdown.slice(cursor));
  }
  return parts.join('');
}

/**
 * Replaces every record-mention token outside Markdown code spans/fences with its rendered HTML chip.
 */
export function ReplaceDocRecordLinksWithChipHtml<
  TLink extends PureParsedDocRecordLink = PureParsedDocRecordLink,
>(
  markdown: string,
  getState: (link: TLink) => DocRecordLinkAccessState,
  options?: { Editable?: boolean },
  extractLinks?: (text: string) => TLink[],
): string {
  if (!markdown || !markdown.includes('@{')) {
    return markdown ?? '';
  }
  const links = extractLinks
    ? extractLinks(markdown)
    : (ExtractDocRecordLinksPure(markdown, { SkipCode: true }) as TLink[]);
  if (links.length === 0) {
    return markdown;
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const link of links) {
    if (link.Token.startIndex > cursor) {
      parts.push(markdown.slice(cursor, link.Token.startIndex));
    }
    parts.push(RenderDocRecordLinkChipHtml(link, getState(link), options));
    cursor = link.Token.endIndex;
  }
  if (cursor < markdown.length) {
    parts.push(markdown.slice(cursor));
  }
  return parts.join('');
}

/**
 * Detects an unclosed `[[query` trigger on the current line before the caret.
 * Returns `null` if no open `[[` exists, if it was closed with `]]`, or if a newline separates it.
 */
export function FindActiveDocLinkTrigger(textBeforeCaret: string): ActiveDocLinkTrigger | null {
  if (!textBeforeCaret) {
    return null;
  }
  const lastOpen = textBeforeCaret.lastIndexOf('[[');
  if (lastOpen === -1) {
    return null;
  }
  const afterOpen = textBeforeCaret.slice(lastOpen + 2);
  if (afterOpen.includes(']]') || afterOpen.includes('\n') || afterOpen.includes('[')) {
    return null;
  }
  return {
    TriggerStart: lastOpen,
    Query: afterOpen,
  };
}

/**
 * Replaces the last unclosed `[[<query>` sequence in `markdown` with `token`.
 */
export function ReplaceDocLinkTriggerWithToken(markdown: string, query: string, token: string): string {
  const needle = `[[${query}`;
  const idx = markdown.lastIndexOf(needle);
  if (idx === -1) {
    return markdown ? `${markdown} ${token}` : token;
  }
  const before = markdown.slice(0, idx);
  const after = markdown.slice(idx + needle.length);
  return `${before}${token}${after}`;
}
